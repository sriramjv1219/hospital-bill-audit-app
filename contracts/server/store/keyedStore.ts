import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";

/**
 * An in-memory store keyed by `(sessionId, recordId)` (security-design.md section 4). A
 * lookup with another session's record ID takes the same path as a missing ID and returns
 * the same `NOT_FOUND`: there is no "exists but not yours" branch (BR3.3, NFR7.4).
 *
 * In-memory calls cannot fail, so the store retry policy is not needed here; stores with
 * real back ends apply it (BR1.8).
 */
export class KeyedStore<T> {
  private readonly bySession = new Map<string, Map<string, T>>();

  /** Adds or replaces a record of the session. */
  put(sessionId: SessionId, recordId: string, value: T): void {
    let records = this.bySession.get(sessionId);
    if (!records) {
      records = new Map();
      this.bySession.set(sessionId, records);
    }
    records.set(recordId, value);
  }

  /** The record, or `undefined` when the session holds no such record. */
  find(sessionId: SessionId, recordId: string): T | undefined {
    return this.bySession.get(sessionId)?.get(recordId);
  }

  /** The record, or `NOT_FOUND`, identical for a missing ID and another session's ID. */
  get(sessionId: SessionId, recordId: string): Result<T> {
    const value = this.find(sessionId, recordId);
    return value === undefined ? fail("NOT_FOUND", "record not found") : ok(value);
  }

  /** Every record of the session, in insertion order. */
  list(sessionId: SessionId): T[] {
    return [...(this.bySession.get(sessionId)?.values() ?? [])];
  }

  /** Removes one record; true when it existed. */
  remove(sessionId: SessionId, recordId: string): boolean {
    const records = this.bySession.get(sessionId);
    const removed = records?.delete(recordId) ?? false;
    if (records && records.size === 0) this.bySession.delete(sessionId);
    return removed;
  }

  /** Removes every record of the session and leaves other sessions untouched. */
  deleteSession(sessionId: SessionId): void {
    this.bySession.delete(sessionId);
  }

  /** How many records the session holds. */
  countFor(sessionId: SessionId): number {
    return this.bySession.get(sessionId)?.size ?? 0;
  }

  /** How many sessions hold at least one record. */
  sessionCount(): number {
    return this.bySession.size;
  }
}
