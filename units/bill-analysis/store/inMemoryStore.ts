import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { PageId, SessionId } from "@/contracts/types/ids";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { MARKER_TTL_MS } from "@/contracts/server/guard/lateWriteGuard";
import { KeyedStore } from "@/contracts/server/store/keyedStore";
import type { ExtractionRecord } from "@/units/bill-analysis/model/reading";
import type {
  BillAnalysisStore,
  StoredBillModel,
  StoredCheckRun,
} from "@/units/bill-analysis/store/billAnalysisStore";

const MODEL_KEY = "bill-model";
const runKey = (runNumber: number) => `run-${runNumber}`;

/** The key IDs a reading's sealed values carry (one member each in the key-usage index). */
export function sealedKeyIds(record: ExtractionRecord): string[] {
  const keys = new Set<string>();
  for (const field of record.headerFields) if ("sealed" in field) keys.add(field.sealed.keyId);
  return [...keys].sort();
}

/** What the in-memory store is built with (tests pass a fake clock). */
export interface InMemoryStoreOptions {
  readonly now?: () => number;
}

/**
 * The in-memory BillAnalysisStore on the contracts keyed store, for the skeleton and the code
 * tests; the real store is chosen with hosting and must offer the same conditional write
 * (logical-components.md "For Infrastructure Design"). In one Node.js process each write checks
 * the marker and writes in the same synchronous step, so no write can land after the marker.
 * Documents are copied in and out, as a real store would.
 */
export class InMemoryBillAnalysisStore implements BillAnalysisStore {
  private readonly readings = new KeyedStore<ExtractionRecord>();
  private readonly models = new KeyedStore<StoredBillModel>();
  private readonly runs = new KeyedStore<StoredCheckRun>();
  private readonly markers = new Map<string, number>();
  /** key ID -> members `sessionId pageId extractionId` (a set, so a repeat write changes nothing). */
  private readonly keyUsage = new Map<string, Set<string>>();
  private readonly now: () => number;

  constructor(options: InMemoryStoreOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  async putPageReading(record: ExtractionRecord): Promise<Result<void>> {
    const closed = this.refuseIfClosed(record.sessionId);
    if (closed) return closed;
    const previous = this.readings.find(record.sessionId, record.pageId);
    // One step: drop the old reading's index members, add the new ones, write the reading.
    if (previous) this.removeMembers(previous);
    this.addMembers(record);
    this.readings.put(record.sessionId, record.pageId, structuredClone(record));
    return okVoid();
  }

  async getPageReading(sessionId: SessionId, pageId: PageId): Promise<Result<ExtractionRecord>> {
    const found = this.readings.get(sessionId, pageId);
    return found.ok ? ok(structuredClone(found.value)) : found;
  }

  async listPageReadings(sessionId: SessionId): Promise<Result<ExtractionRecord[]>> {
    const records = this.readings.list(sessionId).map((r) => structuredClone(r));
    records.sort((a, b) =>
      a.readAt === b.readAt ? a.pageId.localeCompare(b.pageId) : a.readAt.localeCompare(b.readAt),
    );
    return ok(records);
  }

  async putBillModel(sessionId: SessionId, model: StoredBillModel): Promise<Result<void>> {
    const closed = this.refuseIfClosed(sessionId);
    if (closed) return closed;
    this.models.put(sessionId, MODEL_KEY, structuredClone(model));
    return okVoid();
  }

  async getBillModel(sessionId: SessionId): Promise<Result<StoredBillModel>> {
    const found = this.models.get(sessionId, MODEL_KEY);
    return found.ok ? ok(structuredClone(found.value)) : found;
  }

  async putCheckRun(sessionId: SessionId, run: StoredCheckRun): Promise<Result<void>> {
    const closed = this.refuseIfClosed(sessionId);
    if (closed) return closed;
    this.runs.put(sessionId, runKey(run.runNumber), structuredClone(run));
    return okVoid();
  }

  async getCheckRun(sessionId: SessionId, runNumber: number): Promise<Result<StoredCheckRun>> {
    const found = this.runs.get(sessionId, runKey(runNumber));
    return found.ok ? ok(structuredClone(found.value)) : found;
  }

  async listCheckRuns(sessionId: SessionId): Promise<Result<StoredCheckRun[]>> {
    const runs = this.runs.list(sessionId).map((r) => structuredClone(r));
    return ok(runs.sort((a, b) => a.runNumber - b.runNumber));
  }

  async isClosed(sessionId: SessionId): Promise<Result<boolean>> {
    this.purgeExpiredMarkers();
    return ok(this.markers.has(sessionId));
  }

  async closeSession(sessionId: SessionId): Promise<Result<{ deleted: true }>> {
    this.purgeExpiredMarkers();
    // 1. Marker first: from here every write for the session is refused.
    if (!this.markers.has(sessionId)) this.markers.set(sessionId, this.now());
    // 2. Sweep: no new document can appear after the marker, so this is complete.
    for (const record of this.readings.list(sessionId)) this.removeMembers(record);
    this.readings.deleteSession(sessionId);
    this.models.deleteSession(sessionId);
    this.runs.deleteSession(sessionId);
    // 3. Confirm nothing remains.
    if (this.countFor(sessionId) > 0 || this.membersOfSession(sessionId) > 0) {
      return fail("STORE_UNAVAILABLE", "session data remains after deletion");
    }
    return ok({ deleted: true as const });
  }

  async isKeyUnused(keyId: string): Promise<Result<boolean>> {
    return ok((this.keyUsage.get(keyId)?.size ?? 0) === 0);
  }

  /** Documents the session holds (tests). */
  countFor(sessionId: SessionId): number {
    return (
      this.readings.countFor(sessionId) +
      this.models.countFor(sessionId) +
      this.runs.countFor(sessionId)
    );
  }

  /** Members of the key-usage index for a key (tests). */
  keyUsageMembers(keyId: string): string[] {
    return [...(this.keyUsage.get(keyId) ?? [])].sort();
  }

  private refuseIfClosed(sessionId: SessionId) {
    this.purgeExpiredMarkers();
    return this.markers.has(sessionId)
      ? fail("SESSION_INVALID", "session deletion has started")
      : undefined;
  }

  private member(record: ExtractionRecord): string {
    return `${record.sessionId} ${record.pageId} ${record.extractionId}`;
  }

  private addMembers(record: ExtractionRecord): void {
    for (const keyId of sealedKeyIds(record)) {
      const members = this.keyUsage.get(keyId) ?? new Set<string>();
      members.add(this.member(record));
      this.keyUsage.set(keyId, members);
    }
  }

  private removeMembers(record: ExtractionRecord): void {
    for (const keyId of sealedKeyIds(record)) {
      const members = this.keyUsage.get(keyId);
      members?.delete(this.member(record));
      if (members && members.size === 0) this.keyUsage.delete(keyId);
    }
  }

  private membersOfSession(sessionId: SessionId): number {
    let count = 0;
    for (const members of this.keyUsage.values()) {
      for (const member of members) if (member.startsWith(`${sessionId} `)) count += 1;
    }
    return count;
  }

  private purgeExpiredMarkers(): void {
    const now = this.now();
    for (const [sessionId, closedAt] of this.markers) {
      if (now - closedAt >= MARKER_TTL_MS) this.markers.delete(sessionId);
    }
  }
}
