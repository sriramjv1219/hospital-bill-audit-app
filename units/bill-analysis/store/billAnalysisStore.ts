import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { PageId, SessionId } from "@/contracts/types/ids";
import type { ExtractionRecord } from "@/units/bill-analysis/model/reading";

/** A stored bill model: one whole document per session, written in one go (security-design.md section 5). */
export interface StoredBillModel {
  readonly schemaVersion: number;
  readonly [field: string]: unknown;
}

/** A stored check run, one per session and run number. */
export interface StoredCheckRun {
  readonly schemaVersion: number;
  readonly runNumber: number;
  readonly [field: string]: unknown;
}

/**
 * The bill-analysis session store (security-design.md section 5; Infrastructure Design
 * section 6). It holds three kinds of whole document per session: page readings (session and
 * page), the bill model (session) and check runs (session and run number).
 *
 * - Every read and write takes the session ID first; a key outside the session answers
 *   `NOT_FOUND`, exactly like a missing key (contracts BR3.3; NFR7.3).
 * - Every write is conditional, in one step, on the absence of the session's closed-session
 *   marker; once the marker exists every write gets `SESSION_INVALID` (contracts BR5.9).
 * - `closeSession` writes the marker, then sweeps every document of the session and confirms
 *   nothing remains (NFR8.2).
 * - The key-usage index holds one member per sealed page reading (key ID, session ID,
 *   page-reading ID), kept in the same conditional writes; `isKeyUnused` looks it up by key ID,
 *   the one lookup that is not session-first.
 *
 * Errors: `SESSION_INVALID`, `NOT_FOUND`, `STORE_UNAVAILABLE`.
 */
export interface BillAnalysisStore {
  /** Adds or replaces the reading of a page (a re-read replaces it). */
  putPageReading(record: ExtractionRecord): Promise<Result<void>>;
  getPageReading(sessionId: SessionId, pageId: PageId): Promise<Result<ExtractionRecord>>;
  /** Every reading of the session, ordered by when it was read, then by page ID. */
  listPageReadings(sessionId: SessionId): Promise<Result<ExtractionRecord[]>>;
  putBillModel(sessionId: SessionId, model: StoredBillModel): Promise<Result<void>>;
  getBillModel(sessionId: SessionId): Promise<Result<StoredBillModel>>;
  putCheckRun(sessionId: SessionId, run: StoredCheckRun): Promise<Result<void>>;
  getCheckRun(sessionId: SessionId, runNumber: number): Promise<Result<StoredCheckRun>>;
  listCheckRuns(sessionId: SessionId): Promise<Result<StoredCheckRun[]>>;
  /** True once deletion of the session has started. */
  isClosed(sessionId: SessionId): Promise<Result<boolean>>;
  /** Marker, sweep, confirm; idempotent (W8; contracts BR5.4). */
  closeSession(sessionId: SessionId): Promise<Result<{ deleted: true }>>;
  /** True when no stored page reading carries a value sealed with this key (CN-IF1). */
  isKeyUnused(keyId: string): Promise<Result<boolean>>;
}
