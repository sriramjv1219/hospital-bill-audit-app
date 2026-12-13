import "@/units/feedback-insights/boundary";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { GROUPED_RATINGS_THRESHOLD } from "@/contracts/server/schemas/shapes";
import type { RatingReason } from "@/contracts/server/vocabulary/feedback";
import {
  RECORD_RETENTION_MS,
  StoredCaseRecord,
  serialisedBytes,
} from "@/units/feedback-insights/model/record";
import { DeletionRun, GroupRow } from "@/units/feedback-insights/model/storeRows";
import {
  CLOCK_TOLERANCE_MS,
  MAX_DELETION_BATCH,
  RUN_HISTORY_MS,
  clockOutOfBounds,
  invalidArgument,
  type GroupedCountRow,
  type RatingCountsRow,
  type RecordStore,
  type StoreSize,
  type TableUpkeep,
} from "@/units/feedback-insights/store/recordStore";

/*
 * The in-memory record store (plan Step 7): the same rules as the PostgreSQL functions in
 * `migrations/records/0003_functions.sql`, so the one conformance suite runs against both. The
 * container uses it until a hosted record store exists. Nothing here is durable.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** The largest group-row list one record may carry. */
const MAX_GROUP_ROWS = 10_000;

interface StoredEntry {
  readonly record: StoredCaseRecord;
  readonly deleteBy: number;
  readonly groups: readonly GroupRow[];
}

/** How the in-memory store is built. */
export interface InMemoryRecordStoreOptions {
  /** The application's injected clock; the store's own clock is this plus the offset. */
  readonly clock: { now(): number };
  /** The store's clock offset in seconds, as `record_clock.offset_seconds` (0 by default). */
  readonly offsetSeconds?: number;
  /** A test hook that makes an operation fail with the code it answers. */
  readonly fault?: (operation: string) => ErrorCode | undefined;
}

function emptyCounts(): { -readonly [K in keyof RatingCountsRow]: number } {
  return { helpful: 0, notHelpful: 0, wrong: 0, unrated: 0 };
}

function countRating(counts: { -readonly [K in keyof RatingCountsRow]: number }, row: GroupRow) {
  if (row.rating === "helpful") counts.helpful += 1;
  else if (row.rating === "not-helpful") counts.notHelpful += 1;
  else if (row.rating === "wrong") counts.wrong += 1;
  else counts.unrated += 1;
}

function countReason(reasons: Partial<Record<RatingReason, number>>, row: GroupRow) {
  if (row.reason) reasons[row.reason] = (reasons[row.reason] ?? 0) + 1;
}

function groupKey(row: GroupRow): string {
  return JSON.stringify([row.hospitalKey, row.cityKey, row.procedure, row.checkId]);
}

/** The in-memory record store: all four roles. */
export class InMemoryRecordStore implements RecordStore {
  private readonly records = new Map<string, StoredEntry>();
  private readonly runs: { ranAt: number; run: DeletionRun }[] = [];
  private total = 0;
  private offsetSeconds: number;
  private readonly clock: { now(): number };
  private readonly fault?: (operation: string) => ErrorCode | undefined;

  constructor(options: InMemoryRecordStoreOptions) {
    this.clock = options.clock;
    this.offsetSeconds = options.offsetSeconds ?? 0;
    this.fault = options.fault;
  }

  /** Moves the store's clock offset, as the owner may in a test database (R-13). */
  setClockOffset(seconds: number): void {
    this.offsetSeconds = seconds;
  }

  /** Seeds the total after a store loss, as the owner's `set_insurance_total` (tests). */
  setInsuranceTotal(count: number): void {
    this.total = count;
  }

  /** Every record held, expired or not, in no meaningful order (tests). */
  allRecords(): StoredCaseRecord[] {
    return [...this.records.values()].map((e) => structuredClone(e.record));
  }

  // ---------- writer ----------

  async storeRecord(
    record: StoredCaseRecord,
    groups: readonly GroupRow[],
  ): Promise<Result<{ inserted: boolean }>> {
    const down = this.down("storeRecord");
    if (down) return down;
    const parsed = StoredCaseRecord.safeParse(record);
    if (!parsed.success) return invalidArgument();
    const deleteBy = Date.parse(parsed.data.deleteBy);
    const clock = this.storeClock();
    if (deleteBy < clock + 89 * DAY_MS || deleteBy > clock + 90 * DAY_MS + HOUR_MS) {
      return clockOutOfBounds();
    }
    if (groups.length > MAX_GROUP_ROWS) return invalidArgument();
    const rows: GroupRow[] = [];
    for (const group of groups) {
      const row = GroupRow.safeParse(group);
      if (!row.success) return invalidArgument();
      if (row.data.recordId !== parsed.data.recordId) return invalidArgument();
      if (Date.parse(row.data.deleteBy) !== deleteBy) return invalidArgument();
      rows.push(row.data);
    }
    // Exactly one record_first row per (procedure, check ID), and no duplicate key (R-14).
    const firsts = new Map<string, number>();
    const keys = new Set<string>();
    for (const row of rows) {
      const pair = JSON.stringify([row.procedure, row.checkId]);
      firsts.set(pair, (firsts.get(pair) ?? 0) + (row.recordFirst ? 1 : 0));
      const key = JSON.stringify([row.findingRef, row.procedure, row.checkId]);
      if (keys.has(key)) return invalidArgument();
      keys.add(key);
    }
    if ([...firsts.values()].some((n) => n !== 1)) return invalidArgument();
    if (this.records.has(parsed.data.recordId)) return ok({ inserted: false });
    this.records.set(parsed.data.recordId, {
      record: structuredClone(parsed.data),
      deleteBy,
      groups: rows.map((r) => structuredClone(r)),
    });
    return ok({ inserted: true });
  }

  async incrementInsuranceTotal(): Promise<Result<number>> {
    const down = this.down("incrementInsuranceTotal");
    if (down) return down;
    this.total += 1;
    return ok(this.total);
  }

  // ---------- total reader ----------

  async insuranceTotal(): Promise<Result<number>> {
    const down = this.down("insuranceTotal");
    if (down) return down;
    return ok(this.total);
  }

  // ---------- reader ----------

  async groupedCounts(now: number): Promise<Result<GroupedCountRow[]>> {
    const down = this.down("groupedCounts");
    if (down) return down;
    if (!this.nowInBounds(now)) return clockOutOfBounds();
    const live = [...this.records.values()].filter((e) => e.deleteBy > now);
    const byGroup = new Map<string, GroupRow[]>();
    for (const entry of live) {
      for (const row of entry.groups) {
        const key = groupKey(row);
        const list = byGroup.get(key) ?? [];
        list.push(row);
        byGroup.set(key, list);
      }
    }
    const shown: GroupedCountRow[] = [];
    const small: GroupRow[] = [];
    const sortedKeys = [...byGroup.keys()].sort((a, b) => {
      const [x, y] = [JSON.parse(a) as string[], JSON.parse(b) as string[]];
      for (let i = 0; i < 4; i += 1) {
        if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
      }
      return 0;
    });
    for (const key of sortedKeys) {
      const rows = byGroup.get(key) ?? [];
      const records = rows.filter((r) => r.recordFirst).length;
      if (records < GROUPED_RATINGS_THRESHOLD) {
        small.push(...rows);
        continue;
      }
      const ratings = emptyCounts();
      const reasons: Partial<Record<RatingReason, number>> = {};
      for (const row of rows) {
        countRating(ratings, row);
        countReason(reasons, row);
      }
      const [first] = rows;
      shown.push({
        rowKind: "group",
        hospitalKey: first.hospitalKey,
        cityKey: first.cityKey,
        procedure: first.procedure,
        checkId: first.checkId,
        records,
        findings: rows.length,
        ratings,
        reasons,
      });
    }
    const otherRecords = new Set(small.map((r) => r.recordId)).size;
    let other: GroupedCountRow;
    if (otherRecords === 0) {
      other = { rowKind: "other", records: 0, findings: null, ratings: null, reasons: null };
    } else if (otherRecords < GROUPED_RATINGS_THRESHOLD) {
      other = { rowKind: "other", records: null, findings: null, ratings: null, reasons: null };
    } else {
      const ratings = emptyCounts();
      const reasons: Partial<Record<RatingReason, number>> = {};
      for (const row of small) {
        countRating(ratings, row);
        countReason(reasons, row);
      }
      other = { rowKind: "other", records: otherRecords, findings: small.length, ratings, reasons };
    }
    const hidden = otherRecords > 0 && otherRecords < GROUPED_RATINGS_THRESHOLD;
    const total: GroupedCountRow = { rowKind: "total", records: hidden ? null : live.length };
    return ok([...shown, other, total]);
  }

  // ---------- deletion ----------

  async deleteDueRecords(now: number, batch: number): Promise<Result<number>> {
    const down = this.down("deleteDueRecords");
    if (down) return down;
    if (!this.nowInBounds(now)) return clockOutOfBounds();
    if (!Number.isInteger(batch) || batch < 1 || batch > MAX_DELETION_BATCH) {
      return invalidArgument();
    }
    const due = [...this.records.entries()]
      .filter(([, e]) => e.deleteBy <= now)
      .sort(([, a], [, b]) => a.deleteBy - b.deleteBy)
      .slice(0, batch);
    for (const [id] of due) this.records.delete(id);
    return ok(due.length);
  }

  async countDueRecords(now: number, graceSeconds: number): Promise<Result<number>> {
    const down = this.down("countDueRecords");
    if (down) return down;
    if (!this.nowInBounds(now)) return clockOutOfBounds();
    if (!Number.isFinite(graceSeconds) || graceSeconds < 0 || graceSeconds > 86_400) {
      return invalidArgument();
    }
    const before = now - graceSeconds * 1000;
    return ok([...this.records.values()].filter((e) => e.deleteBy < before).length);
  }

  async storeSize(): Promise<Result<StoreSize>> {
    const down = this.down("storeSize");
    if (down) return down;
    let storeBytes = 0;
    let groupRowCount = 0;
    for (const entry of this.records.values()) {
      storeBytes += serialisedBytes(entry.record) + serialisedBytes(entry.groups);
      groupRowCount += entry.groups.length;
    }
    return ok({ storeBytes, recordCount: this.records.size, groupRowCount });
  }

  async upkeep(): Promise<Result<TableUpkeep[]>> {
    const down = this.down("upkeep");
    if (down) return down;
    // Memory has no routine cleanup to wait for: deleted rows are gone at once.
    return ok(
      ["deletion_runs", "record_groups", "records"].map((table) => ({
        table,
        cleanupAgeHours: 0,
        cleanupOn: true,
      })),
    );
  }

  async clockOffset(): Promise<Result<number>> {
    const down = this.down("clockOffset");
    if (down) return down;
    return ok(this.offsetSeconds);
  }

  async recordDeletionRun(run: DeletionRun): Promise<Result<void>> {
    const down = this.down("recordDeletionRun");
    if (down) return down;
    const parsed = DeletionRun.safeParse(run);
    if (!parsed.success) return invalidArgument();
    const ranAt = Date.parse(parsed.data.ranAt);
    if (!this.nowInBounds(ranAt)) return clockOutOfBounds();
    this.runs.push({ ranAt, run: parsed.data });
    return okVoid();
  }

  async deleteOldRuns(now: number): Promise<Result<number>> {
    const down = this.down("deleteOldRuns");
    if (down) return down;
    if (!this.nowInBounds(now)) return clockOutOfBounds();
    const before = this.runs.length;
    const kept = this.runs.filter((r) => r.ranAt >= now - RUN_HISTORY_MS);
    this.runs.splice(0, this.runs.length, ...kept);
    return ok(before - kept.length);
  }

  /** The run history held (tests). */
  deletionRuns(): DeletionRun[] {
    return this.runs.map((r) => ({ ...r.run }));
  }

  // ---------- internals ----------

  private storeClock(): number {
    return this.clock.now() + this.offsetSeconds * 1000;
  }

  private nowInBounds(now: number): boolean {
    return Number.isFinite(now) && Math.abs(now - this.storeClock()) <= CLOCK_TOLERANCE_MS;
  }

  private down(operation: string): Result<never> | undefined {
    const code = this.fault?.(operation);
    return code ? fail(code, "record store fault") : undefined;
  }
}

/** The retention the store's bounds assume, re-exported for the tests (BR6.2). */
export const STORE_RETENTION_MS = RECORD_RETENTION_MS;
