import "server-only";
import type { ExportId, TestBillId } from "@/contracts/types/ids";
import type { ExportArchiveRecord, TestBillRecord } from "@/units/test-set-quality/model/entities";
import {
  allPartsServed,
  newestFirst,
  withPart,
  type AccuracyExportRecord,
  type AccuracyRunRecord,
  type PromotionRecord,
} from "@/units/test-set-quality/model/runs";
import { StoreRefusal, type TestSetTx } from "@/units/test-set-quality/store/store";

/*
 * The Bolt 26 operations of the in-memory test-set store (code-generation Step 46): runs,
 * promotion records and exports. They keep the PostgreSQL store's rules: a run imported once, one
 * pending record per check, a record that moves once from pending, one export in progress per
 * account, generation-checked build updates, and a part record that sets `downloaded` once.
 * Transactions of the in-memory store already run one at a time, so its locks need no code here.
 */

/** The Bolt 26 part of the in-memory state. */
export interface Bolt26State {
  runs: Map<string, AccuracyRunRecord>;
  promotions: Map<string, PromotionRecord>;
  accuracyExports: Map<string, AccuracyExportRecord>;
  bills: Map<string, TestBillRecord>;
  archives: Map<string, ExportArchiveRecord>;
  /** `exportId|testBillId` of each archive's stored selection. */
  archiveBills: Set<string>;
}

/** The Bolt 26 operations of the transaction port. */
export type Bolt26Tx = Pick<
  TestSetTx,
  | "insertRun"
  | "run"
  | "runs"
  | "billsByIds"
  | "withdrawnBillIds"
  | "insertPromotion"
  | "promotion"
  | "promotions"
  | "pendingPromotionOf"
  | "pendingPromotionsBefore"
  | "settlePromotion"
  | "startArchive"
  | "archiveBillIds"
  | "claimArchive"
  | "refreshArchive"
  | "lockArchive"
  | "lockArchiveBills"
  | "markArchiveReady"
  | "markArchiveLost"
  | "insertAccuracyExport"
  | "accuracyExports"
  | "recordPart"
>;

const copy = <T>(value: T): T => structuredClone(value);
const ms = (instant: string) => Date.parse(instant);

/** The Bolt 26 operations over the in-memory state; `op` runs the store's fault and delay hooks. */
export function bolt26Ops(s: () => Bolt26State, op: (name: string) => Promise<void>): Bolt26Tx {
  const selection = (id: ExportId): TestBillId[] =>
    [...s().archiveBills]
      .filter((k) => k.startsWith(`${id}|`))
      .map((k) => k.slice(id.length + 1) as TestBillId)
      .sort();
  return {
    async insertRun(run) {
      await op("insertRun");
      if ([...s().runs.values()].some((r) => r.runId === run.runId))
        throw new StoreRefusal("ALREADY_IMPORTED", "this run was imported before");
      if (s().runs.has(run.accuracyRunId))
        throw new StoreRefusal("VALIDATION_FAILED", "run ID already used");
      s().runs.set(run.accuracyRunId, copy(run));
    },
    async run(id) {
      await op("run");
      return copy(s().runs.get(id));
    },
    async runs() {
      await op("runs");
      return copy(newestFirst([...s().runs.values()]));
    },
    async billsByIds(ids) {
      await op("billsByIds");
      const wanted = new Set(ids);
      return copy(
        [...s().bills.values()]
          .filter((b) => wanted.has(b.testBillId))
          .sort((a, b) => (a.testBillId < b.testBillId ? -1 : 1)),
      );
    },
    async withdrawnBillIds() {
      await op("withdrawnBillIds");
      return [...s().bills.values()]
        .filter((b) => b.state === "withdrawn")
        .map((b) => b.testBillId)
        .sort();
    },
    async insertPromotion(record) {
      await op("insertPromotion");
      if (s().promotions.has(record.promotionId))
        throw new StoreRefusal("VALIDATION_FAILED", "promotion ID already used");
      if (!s().runs.has(record.accuracyRunId)) throw new StoreRefusal("NOT_FOUND", "no such run");
      if (
        [...s().promotions.values()].some(
          (p) => p.checkId === record.checkId && p.status === "pending",
        )
      )
        throw new StoreRefusal("LIBRARY_BUSY", "a promotion of this check is pending");
      s().promotions.set(record.promotionId, copy(record));
    },
    async promotion(id) {
      await op("promotion");
      return copy(s().promotions.get(id));
    },
    async promotions() {
      await op("promotions");
      return copy(
        [...s().promotions.values()].sort(
          (a, b) =>
            ms(b.requestedAt) - ms(a.requestedAt) || (a.promotionId < b.promotionId ? 1 : -1),
        ),
      );
    },
    async pendingPromotionOf(checkId) {
      await op("pendingPromotionOf");
      return copy(
        [...s().promotions.values()].find((p) => p.checkId === checkId && p.status === "pending"),
      );
    },
    async pendingPromotionsBefore(before) {
      await op("pendingPromotionsBefore");
      return copy(
        [...s().promotions.values()]
          .filter((p) => p.status === "pending" && ms(p.requestedAt) <= ms(before))
          .sort((a, b) => ms(a.requestedAt) - ms(b.requestedAt)),
      );
    },
    async settlePromotion(id, status, failedReason, settledAt) {
      await op("settlePromotion");
      const p = s().promotions.get(id);
      if (!p || p.status !== "pending") return false;
      const { failedReason: _old, ...rest } = p;
      void _old;
      s().promotions.set(id, {
        ...rest,
        status,
        ...(status === "failed" && failedReason ? { failedReason } : {}),
        settledAt,
      });
      return true;
    },
    async startArchive(archive, bills, now) {
      await op("startArchive");
      const busy = [...s().archives.values()].some(
        (a) =>
          a.createdBy === archive.createdBy &&
          (a.state === "building" ||
            (a.state === "ready" && a.expiresAt !== undefined && ms(a.expiresAt) > ms(now))),
      );
      if (busy)
        throw new StoreRefusal("ALREADY_IN_FORCE", "an export of this account is in progress");
      if (s().archives.has(archive.exportId))
        throw new StoreRefusal("VALIDATION_FAILED", "archive already exists");
      for (const b of bills)
        if (!s().bills.has(b)) throw new StoreRefusal("NOT_FOUND", "referenced row missing");
      s().archives.set(archive.exportId, copy(archive));
      for (const b of bills) s().archiveBills.add(`${archive.exportId}|${b}`);
    },
    async archiveBillIds(id) {
      await op("archiveBillIds");
      return selection(id);
    },
    async claimArchive(now, stallMs, maxAttempts) {
      await op("claimArchive");
      const cutoff = ms(now) - stallMs;
      const stalled = (a: ExportArchiveRecord) =>
        a.claimedAt !== undefined &&
        a.lastProgressAt !== undefined &&
        ms(a.lastProgressAt) < cutoff;
      const failed: ExportId[] = [];
      for (const a of [...s().archives.values()].sort((x, y) => (x.exportId < y.exportId ? -1 : 1)))
        if (a.state === "building" && stalled(a) && a.attempts >= maxAttempts) {
          s().archives.set(a.exportId, { ...a, state: "failed", closedAt: now });
          failed.push(a.exportId);
        }
      const building = [...s().archives.values()].filter((a) => a.state === "building");
      const due = building
        .filter((a) => (a.claimedAt === undefined || stalled(a)) && a.attempts < maxAttempts)
        .filter(
          (a) =>
            !building.some(
              (o) =>
                o.exportId !== a.exportId &&
                o.claimedAt !== undefined &&
                o.lastProgressAt !== undefined &&
                ms(o.lastProgressAt) >= cutoff,
            ),
        )
        .sort((x, y) => ms(x.createdAt) - ms(y.createdAt) || (x.exportId < y.exportId ? -1 : 1))[0];
      if (!due) return { failed };
      const claimed: ExportArchiveRecord = {
        ...due,
        generation: due.generation + 1,
        claimedAt: now,
        lastProgressAt: now,
        attempts: due.attempts + 1,
      };
      s().archives.set(due.exportId, claimed);
      return { claimed: copy(claimed), failed };
    },
    async refreshArchive(id, generation, at) {
      await op("refreshArchive");
      const a = s().archives.get(id);
      if (!a || a.state !== "building" || a.generation !== generation) return false;
      s().archives.set(id, { ...a, lastProgressAt: at });
      return true;
    },
    async lockArchive(id) {
      await op("lockArchive");
      return copy(s().archives.get(id));
    },
    async lockArchiveBills(id) {
      await op("lockArchiveBills");
      return selection(id).flatMap((b) => {
        const bill = s().bills.get(b);
        return bill
          ? [{ testBillId: bill.testBillId, source: bill.source, state: bill.state }]
          : [];
      });
    },
    async markArchiveReady(id, generation, built) {
      await op("markArchiveReady");
      const a = s().archives.get(id);
      if (!a || a.state !== "building" || a.generation !== generation) return false;
      s().archives.set(id, { ...a, state: "ready", readyGeneration: generation, ...built });
      return true;
    },
    async markArchiveLost(id, generation, state, at) {
      await op("markArchiveLost");
      const a = s().archives.get(id);
      if (!a || a.state !== "building" || a.generation !== generation) return false;
      s().archives.set(id, { ...a, state, closedAt: at });
      return true;
    },
    async insertAccuracyExport(record) {
      await op("insertAccuracyExport");
      if (s().accuracyExports.has(record.exportId))
        throw new StoreRefusal("VALIDATION_FAILED", "export already recorded");
      s().accuracyExports.set(record.exportId, copy(record));
    },
    async accuracyExports() {
      await op("accuracyExports");
      return copy([...s().accuracyExports.values()]);
    },
    async recordPart(id, readyGeneration, part, at) {
      await op("recordPart");
      const a = s().archives.get(id);
      if (!a || a.state !== "ready" || a.readyGeneration !== readyGeneration) return undefined;
      const partsServed = withPart(a.partsServed, part);
      const done = a.partCount !== undefined && allPartsServed(partsServed, a.partCount);
      const next: ExportArchiveRecord = {
        ...a,
        partsServed,
        ...(done ? { state: "downloaded" as const, closedAt: at } : {}),
      };
      s().archives.set(id, next);
      return copy(next);
    },
  };
}
