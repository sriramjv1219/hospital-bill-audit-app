// The record store port (code-generation Step 9; security-design section 9; reliability-design
// sections 3 to 7). Every call names the session first, so a record of another session is never
// read or written: it answers as absent, and the caller answers NOT_FOUND.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { DocumentId, FileId, PageId, SessionId } from "@/contracts/types/ids";
import type { BillStage } from "@/contracts/types/shapes";
import type {
  IntakeChecklist,
  IntakeDocument,
  IntakeFile,
  IntakePage,
  Millis,
  UploadState,
} from "@/units/document-intake/model/records";

/** The per-session lock waits at most this long (reliability-design section 4). */
export const SESSION_LOCK_TIMEOUT_MS = 5_000;

/**
 * The reason of the STORE_UNAVAILABLE a lock wait over 5 s answers: the call's outcome is `busy`
 * with reason `lock-wait` (observability-design section 1).
 */
export const LOCK_BUSY_REASON = "session lock busy";

/** The fields of a file a conditional update may change. */
export type FilePatch = Partial<
  Omit<
    IntakeFile,
    | "fileId"
    | "sessionId"
    | "groupingKey"
    | "announceSeq"
    | "sizeBytes"
    | "sha256"
    | "replacesPageId"
    | "announcedAt"
    | "chunkSize"
    | "chunkCount"
  >
>;

/**
 * The fields of a page a write may change: its reading results (migration 0002; BR7.1), and the
 * re-upload, order and title-match fields (migration 0003; BR4.3, BR6.3, BR7.2 to BR7.4, BR7.7).
 */
export type PagePatch = Partial<
  Pick<
    IntakePage,
    | "readState"
    | "legibility"
    | "printedPage"
    | "printedTotal"
    | "contentFound"
    | "detectedOrder"
    | "reuploadRequested"
    | "replacedByFileId"
    | "reuploadSkipped"
    | "titleType"
  >
>;

/** The fields of a document a write may change: its order used (migration 0003; BR4.3, BR4.4). */
export type DocumentPatch = Partial<Pick<IntakeDocument, "pageOrder" | "orderChanged">>;

/** What the bill-model step answered, as `recordBillModelResults` keeps it (W11 step 2). */
export interface BillModelResults {
  readonly duplicatePages: IntakeChecklist["duplicatePages"];
  readonly summaryBillFileIds: IntakeChecklist["summaryBillFileIds"];
}

/** When a conditional update applies: the file must be in one of these states and at this attempt. */
export interface FileCondition {
  readonly states?: readonly UploadState[];
  readonly splitAttempt?: number;
}

/** What inserting a file answers: the new record, or the pending replacement already there. */
export type InsertFileAnswer =
  { readonly inserted: IntakeFile } | { readonly pendingReplacement: FileId };

/** Reads inside one session, with or without the lock. */
export interface IntakeReader {
  readonly sessionId: SessionId;
  checklist(): Promise<IntakeChecklist | undefined>;
  files(): Promise<IntakeFile[]>;
  file(fileId: FileId): Promise<IntakeFile | undefined>;
  documents(): Promise<IntakeDocument[]>;
  pages(fileId?: FileId): Promise<IntakePage[]>;
}

/** Writes inside one session, under the session lock (one transaction). */
export interface IntakeTx extends IntakeReader {
  /** Sets the bill stage, creating the checklist row if needed (W1). */
  setBillStage(stage: BillStage, at: Millis): Promise<IntakeChecklist>;
  /** Marks the session's deletion as started; every later chunk, completion and deletion write checks it. */
  markDeletionStarted(at: Millis): Promise<void>;
  /** The next announce sequence number of the session (BR4.1). */
  takeAnnounceSeq(): Promise<number>;
  /** Inserts a new file; a second pending replacement of a page answers the first (NFR3.7). */
  insertFile(file: IntakeFile): Promise<InsertFileAnswer>;
  /**
   * Changes a file only when it is in one of `condition.states` and at `condition.splitAttempt`,
   * answering the changed record, or `undefined` when the condition did not hold.
   */
  updateFile(
    fileId: FileId,
    patch: FilePatch,
    condition?: FileCondition,
  ): Promise<IntakeFile | undefined>;
  insertDocument(document: IntakeDocument): Promise<void>;
  /** Changes a document's order fields, answering the changed document, or `undefined` when absent. */
  updateDocument(documentId: DocumentId, patch: DocumentPatch): Promise<IntakeDocument | undefined>;
  insertPages(pages: readonly IntakePage[]): Promise<void>;
  /** Changes a page's reading fields, answering the changed page, or `undefined` when absent. */
  updatePage(pageId: PageId, patch: PagePatch): Promise<IntakePage | undefined>;
  /**
   * Replaces the bill model's duplicate pairs and summary-bill files and sets `lastBillModelAt`,
   * creating the checklist row if needed (W11 step 2).
   */
  setBillModelResults(results: BillModelResults, at: Millis): Promise<IntakeChecklist>;
  deletePagesOf(fileId: FileId): Promise<void>;
  /** Deletes every record of the session (W15); idempotent. */
  deleteSession(): Promise<void>;
  /** Marks the session as the external probe's, creating the checklist row if needed (R-06). */
  markProbeSession(): Promise<void>;
}

/** What the clean-up job asks for across sessions (W16; reliability-design section 9, step 3). */
export interface SweepFileQuery {
  /** Files with bytes whose last write is before this are past the 24-hour cap (BR9.3). */
  readonly lastWriteBefore: Millis;
  /** Files `splitting` since before this are stuck (BR9.4). */
  readonly splitStartedBefore: Millis;
  /** The most files answered in one run. */
  readonly limit: number;
}

/** The clean-up job's reads across sessions (W16). Every write still goes through the session lock. */
export interface IntakeSweepStore {
  /** The sessions with any record, oldest first, at most `limit` (reliability-design section 9). */
  sweepSessions(limit: number): Promise<Result<SessionId[]>>;
  /** Files past the cap with bytes, stuck cuts, and files with `cleanupPending` (R-04). */
  sweepFiles(query: SweepFileQuery): Promise<Result<IntakeFile[]>>;
  /** How many files are in each state, for the files-by-state gauge (observability-design 1). */
  stateCounts(): Promise<Result<Partial<Record<UploadState, number>>>>;
}

/** The record store. */
export interface IntakeStore {
  /**
   * Runs `body` in one transaction holding the session's lock (`SELECT ... FOR UPDATE` on the
   * checklist row). With `create`, the checklist row is made first when absent. A wait over 5 s
   * answers STORE_UNAVAILABLE with {@link LOCK_BUSY_REASON}; a failure inside `body` rolls back.
   * Without a checklist row (and without `create`) `body` runs with no lock to hold: the session
   * has no files yet.
   */
  withSessionLock<T>(
    sessionId: SessionId,
    options: { readonly create?: boolean },
    body: (tx: IntakeTx) => Promise<Result<T>>,
  ): Promise<Result<T>>;
  /** Runs `body` with a consistent read of the session, without the lock. */
  read<T>(
    sessionId: SessionId,
    body: (reader: IntakeReader) => Promise<Result<T>>,
  ): Promise<Result<T>>;
  /** Ends the store's connections. */
  close(): Promise<void>;
}
