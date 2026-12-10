import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import type { ReportId, SessionId } from "@/contracts/types/ids";
import type {
  ChunkPart,
  FirstLookSummary,
  MarksDocument,
  RevisionChunk,
  RevisionHeader,
  RevisionPointer,
} from "@/units/findings-report/model/stored";

/** What `openRevision` answers: the number the build now holds. */
export interface OpenedRevision {
  readonly revision: number;
  readonly reportId: ReportId;
  /** The revision served when this one opened, if any. */
  readonly current?: number;
}

/**
 * The findings-report store (security-design sections 1 and 10; R-01, R-11, R-12). Every call
 * takes the session ID first and reaches that session's documents only: a key outside the
 * caller's session answers `NOT_FOUND`, the same as a missing one (NFR7.1). Writes are refused
 * with `SESSION_INVALID` once the session's closed marker exists, and a build's writes are refused
 * with `VALIDATION_FAILED` once a later build has opened (it no longer holds `latestStarted`).
 * Any call may fail with `STORE_UNAVAILABLE`.
 */
export interface ReportStore {
  /** The pointer, or `undefined` before the first build. */
  readPointer(sessionId: SessionId): Promise<Result<RevisionPointer | undefined>>;
  /**
   * Opens the next revision: an atomic compare-and-set of `latestStarted` from `expectedLatest`
   * (0 when no pointer exists) to `expectedLatest + 1`. Creates the pointer with `reportId` when
   * none exists. `VALIDATION_FAILED` when `latestStarted` moved since it was read.
   */
  openRevision(
    sessionId: SessionId,
    expectedLatest: number,
    reportId: ReportId,
  ): Promise<Result<OpenedRevision>>;
  /** Writes one chunk; conditional on holding `latestStarted == revision` and no marker. */
  writeChunk(
    sessionId: SessionId,
    revision: number,
    part: ChunkPart,
    index: number,
    chunk: RevisionChunk,
  ): Promise<Result<void>>;
  /** Writes the header; conditional as `writeChunk`. */
  writeHeader(sessionId: SessionId, header: RevisionHeader): Promise<Result<void>>;
  /** A revision's header, or `NOT_FOUND`. */
  readHeader(sessionId: SessionId, revision: number): Promise<Result<RevisionHeader>>;
  /** The chunks the header lists, in its order; `NOT_FOUND` when any is missing. */
  readChunks(sessionId: SessionId, header: RevisionHeader): Promise<Result<RevisionChunk[]>>;
  /**
   * Makes `revision` current in one atomic step and, for a first-look revision, writes the first
   * look in the same step (refinement 1). Conditional on `latestStarted == revision`, `current`
   * older than `revision`, its header present and building, and no marker.
   */
  publish(
    sessionId: SessionId,
    revision: number,
    firstLook?: FirstLookSummary,
  ): Promise<Result<void>>;
  /** Deletes one revision's documents; never the current one. Safe to repeat. */
  deleteRevision(sessionId: SessionId, revision: number): Promise<Result<void>>;
  /** Deletes every revision below `revision` (after a publish, refinement 2). */
  deleteRevisionsBelow(sessionId: SessionId, revision: number): Promise<Result<void>>;
  /** Deletes every revision below `revision` except the current one (R-11, refinement 5). */
  sweepAtOpen(sessionId: SessionId, revision: number): Promise<Result<void>>;
  /** The first look, or `undefined`. */
  readFirstLook(sessionId: SessionId): Promise<Result<FirstLookSummary | undefined>>;
  /** The marks document, or `undefined`. */
  readMarks(sessionId: SessionId): Promise<Result<MarksDocument | undefined>>;
  /** Replaces the marks document whole; refused after the marker. */
  replaceMarks(sessionId: SessionId, marks: MarksDocument): Promise<Result<void>>;
  /** Writes the closed marker: every later write is refused (BR1.6). Safe to repeat. */
  closeSession(sessionId: SessionId): Promise<Result<void>>;
  /** The keys of every document the session holds. */
  listSession(sessionId: SessionId): Promise<Result<string[]>>;
  /** Deletes every document of the session; the marker stays. Safe to repeat. */
  deleteSession(sessionId: SessionId): Promise<Result<void>>;
  /** True when the session holds no document. */
  confirmEmpty(sessionId: SessionId): Promise<Result<boolean>>;
}
