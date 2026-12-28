/**
 * The C7 to C14 in-process unit interfaces (contract-summary.md). Every operation returns
 * `Promise<Result<T>>` (BR1.1); every input type is derived from its schema in
 * `contracts/server/schemas/operations.ts` (NFR7.1).
 *
 * Client-safe: type declarations only (NFR7.6).
 */
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type {
  AccuracyRunId,
  CaseId,
  ChangeId,
  CheckId,
  CorrectionId,
  DocumentId,
  ExportId,
  FileId,
  JobId,
  LineId,
  PageId,
  PromotionId,
  ReportId,
  SessionId,
  StaffId,
  StaffSessionId,
  TestBillId,
  UploadId,
} from "@/contracts/types/ids";
import type {
  AccuracyRunResult,
  CaseView,
  CheckOutcome,
  ConsentedClinicalSummary,
  GroupedRatings,
  Checklist,
  ConsistencyIssue,
  DocumentType,
  ExtractionResult,
  FirstLook,
  LineView,
  LinesView,
  Progress,
  ConsentedFinding,
  GeneratedLetter,
  ReportBillDetailsInput,
  ReportContent,
  RuleSnapshot,
  WordingProblem,
} from "@/contracts/types/shapes";
import type {
  BetaHandoverSink,
  ScheduledJob,
  SessionDataOwner,
} from "@/contracts/types/interfaces/c6";
import type * as Ops from "@/contracts/server/schemas/operations";
import type { Deadline } from "@/contracts/server/deadline";

type In<S extends z.ZodType> = z.output<S>;

// ---------- C7 session-privacy ----------

/**
 * Whether the consent and declaration gates have been passed (US1.4 to US1.7). `betaAnswered` is
 * true once the closed-beta tester has agreed or declined, and always true with the beta switch off
 * (session-privacy CN-SP2; BR4.1, BR9.2).
 */
export interface SessionGates {
  readonly noticeShown: boolean;
  readonly processingConsent: boolean;
  readonly declarationsComplete: boolean;
  readonly betaAnswered: boolean;
}

/** Input of `startSession` (C7 session-privacy), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type StartSessionInput = In<typeof Ops.StartSessionInput>;
/** Input of `resolveSession` (C7 session-privacy), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type ResolveSessionInput = In<typeof Ops.ResolveSessionInput>;
/** Why a route resolves a session: `discard` or `finish` (CN-SP15), derived from its schema (NFR7.1). */
export type ResolvePurpose = In<typeof Ops.ResolvePurpose>;
/** Input of `recordConsent` (C7 session-privacy), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type RecordConsentInput = In<typeof Ops.RecordConsentInput>;
/** Input of `recordDeclaration` (C7 session-privacy), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type RecordDeclarationInput = In<typeof Ops.RecordDeclarationInput>;
/** Input of `recordBetaConsent` (C7 session-privacy, CN-SP7), derived from its schema (NFR7.1). */
export type RecordBetaConsentInput = In<typeof Ops.RecordBetaConsentInput>;
/** Input of `recordStorageConsent` (C7 session-privacy), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type RecordStorageConsentInput = In<typeof Ops.RecordStorageConsentInput>;
/** Why a session ends: finished, idle or discarded (D-CD13), derived from its schema (NFR7.1). */
export type EndReason = In<typeof Ops.EndReason>;
/** Input of `endSession` (C7 session-privacy), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type EndSessionInput = In<typeof Ops.EndSessionInput>;

/** What `startSession` answers (CN-SP11). */
export interface StartedSession {
  readonly sessionId: SessionId;
  /** False when the cookie's live session was kept (the route answers 200). */
  readonly isNew: boolean;
  /**
   * With `replaceExisting` only: true when every owner confirmed the old session's deletion within
   * the wait (7 s), false when its deletion goes on in the background.
   */
  readonly previousDeleted?: boolean;
}

/** What `resolveSession` answers (CN-SP1, CN-SP2). */
export interface ResolvedSession {
  readonly sessionId: SessionId;
  readonly gates: SessionGates;
  /** True once the first file chunk was admitted: consent and declarations can no longer change. */
  readonly answersLocked: boolean;
  /** True only for a complete adult declaration `patient-has-passed-away` (BR3.7); for wording only. */
  readonly patientDeceased: boolean;
}

/** What `endSession` and `discardEverything` answer within the route's 10 s (CN-SP12). */
export interface EndingAnswer {
  /** True when every owner confirmed the deletion before the answer. */
  readonly deletionConfirmed: boolean;
}

/** C7: sessions, gates and the one way a session ends (D-CD13). */
export interface SessionPrivacy {
  /**
   * A new session, or the caller's existing live session kept (`isNew: false`). With
   * `replaceExisting`, the cookie's session is ended as discarded first and `previousDeleted` says
   * whether its deletion was confirmed (CN-SP11). `probe` marks a probe session, which is not
   * counted. Errors: STORE_UNAVAILABLE, INTERNAL.
   */
  startSession(input?: StartSessionInput, deadline?: Deadline): Promise<Result<StartedSession>>;
  /**
   * The session, its gates, `answersLocked` and `patientDeceased` (CN-SP1). With `purpose`
   * `discard` or `finish` an ENDING session is answered too, with no idle-end check (CN-SP15). A
   * session past its idle end is refused and its idle end started (CN-SP14). Errors:
   * SESSION_INVALID, STORE_UNAVAILABLE (never a live session by default), INTERNAL.
   */
  resolveSession(input: ResolveSessionInput, deadline?: Deadline): Promise<Result<ResolvedSession>>;
  /**
   * The notice, the processing consent and the two version IDs (CN-SP4). Errors: ANSWERS_LOCKED
   * once the answers are locked, VALIDATION_FAILED (notice not shown, unknown version ID),
   * SESSION_INVALID, STORE_UNAVAILABLE.
   */
  recordConsent(input: RecordConsentInput): Promise<Result<void>>;
  /**
   * The declaration for the chosen path (CN-SP3). Errors: DECLARATION_INCOMPLETE, VALIDATION_FAILED
   * (a field of another path), ANSWERS_LOCKED, SESSION_INVALID, STORE_UNAVAILABLE.
   */
  recordDeclaration(input: RecordDeclarationInput): Promise<Result<void>>;
  /**
   * The closed-beta answer (CN-SP7). Errors: VALIDATION_FAILED (switch off, unknown version ID),
   * ANSWERS_LOCKED, SESSION_INVALID, STORE_UNAVAILABLE.
   */
  recordBetaConsent(input: RecordBetaConsentInput): Promise<Result<void>>;
  /**
   * Checks every gate and locks the answers in one write; safe to repeat (CN-SP6). The chunk route
   * calls it before the first chunk is passed on. Errors: GATE_NOT_PASSED, SESSION_INVALID,
   * STORE_UNAVAILABLE, INTERNAL.
   */
  lockAnswers(sessionId: SessionId): Promise<Result<void>>;
  /**
   * The storage answer, accepted only once the full report is ready (CN-SP8). Errors:
   * GATE_NOT_PASSED (report not ready), SESSION_INVALID, STORE_UNAVAILABLE, INTERNAL.
   */
  recordStorageConsent(input: RecordStorageConsentInput): Promise<Result<void>>;
  /** Real taps and typing only; `GET /api/progress` never calls it (D-CD2). */
  touchActivity(sessionId: SessionId, deadline?: Deadline): Promise<Result<void>>;
  idleStatus(
    sessionId: SessionId,
  ): Promise<Result<{ idleSeconds: number; warn: boolean; paused: boolean }>>;
  /** Resumable and never repeats a finished step (BR5.10, CN-4); `deletionConfirmed` (CN-SP12). */
  endSession(input: EndSessionInput): Promise<Result<{ ending: true } & EndingAnswer>>;
  /** `endSession` with reason `discarded`, or the discard override on an ENDING session (CN-SP15). */
  discardEverything(
    sessionId: SessionId,
  ): Promise<Result<{ deletionStarted: true } & EndingAnswer>>;
  /** Every 60 s: ends idle sessions and resumes every ENDING session (BR5.10). */
  readonly idleSweep: ScheduledJob;
}

// ---------- C8 document-intake ----------

/** Input of `announceFile` (C8 document-intake), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type AnnounceFileInput = In<typeof Ops.AnnounceFileInput>;
/** Input of `fileRef` (C8 document-intake), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type FileRefInput = In<typeof Ops.FileRefInput>;
/** Input of `appendChunk` (C8 document-intake), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type AppendChunkInput = In<typeof Ops.AppendChunkInput>;
/** Input of `unlockPdf` (C8 document-intake), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type UnlockPdfInput = In<typeof Ops.UnlockPdfInput>;
/** Input of `setDocumentType` (C8 document-intake), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type SetDocumentTypeInput = In<typeof Ops.SetDocumentTypeInput>;
/** Input of `setBillStage` (C8 document-intake), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type SetBillStageInput = In<typeof Ops.SetBillStageInput>;
/** Input of `pageRef` (C8 document-intake), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type PageRefInput = In<typeof Ops.PageRefInput>;
/** Input of `recordReadResults` (C8 document-intake, CN-DI2), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type RecordReadResultsInput = In<typeof Ops.RecordReadResultsInput>;
/** Input of `skipReupload` (C8 document-intake, CN-DI2), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type SkipReuploadInput = In<typeof Ops.SkipReuploadInput>;
/**
 * Input of `checkChunk` (C8 document-intake; session-privacy NFR Requirements R-12), derived from
 * its schema (NFR7.1). The operation answers as `appendChunk` would and stores no bytes. Errors:
 * SESSION_INVALID, NOT_FOUND, UPLOAD_OFFSET_MISMATCH, VALIDATION_FAILED, UNSUPPORTED_FORMAT,
 * STORE_UNAVAILABLE.
 */
export type CheckChunkInput = In<typeof Ops.CheckChunkInput>;

/** Input of `recordBillModelResults` (C8 document-intake, CN-DI2), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type RecordBillModelResultsInput = In<typeof Ops.RecordBillModelResultsInput>;
/** Input of `confirmBetaReferenceCodesShown` (C8 document-intake, CN-DI2; W14), derived from its schema (NFR7.1). */
export type ConfirmBetaReferenceCodesShownInput = In<
  typeof Ops.ConfirmBetaReferenceCodesShownInput
>;
/** What `betaReferenceCodes` answers (C8 document-intake, CN-DI2; W14). */
export type BetaReferenceCodes = z.output<typeof Ops.BetaReferenceCodes>;
/** The answer of `billModelInputs` (C8 document-intake, BR11.1, CN-DI2), derived from its schema (NFR7.1). */
export type BillModelInputs = z.output<typeof Ops.BillModelInputs>;
/** One file of `billModelInputs` and of `buildBillModel`'s `documents` (CN-DI1, CN-DI2). */
export type BillModelDocument = z.output<typeof Ops.BillModelDocument>;
/** A page left out as a copy of another, and the page kept (CN-DI1). */
export type DuplicatePagePair = z.output<typeof Ops.DuplicatePagePair>;
/** Where a family's type choice applies: the photo document or one file (BR6.4, CN-DI2). */
export type DocumentScope = z.output<typeof Ops.DocumentScope>;

/** The answer of `listFiles` (C8 document-intake, BR3.9), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type FileListing = z.output<typeof Ops.FileListing>;
/** One listed file (C8 document-intake, BR3.9). */
export type ListedFile = z.output<typeof Ops.ListedFile>;

/** Where a page came from (change note CN-CP3): a page of a PDF, or a photo. */
export type PageSource = z.output<typeof Ops.PageSource>;

/**
 * A page ready for case-processing to read. `documentId` is added by change note CN-DI2, `source`
 * by CN-CP3 (from the file's format, which document-intake already holds; it picks the 8-minute
 * read budget and the 10-minute first-look expectation, case-processing BR3.2 and BR6.2).
 */
export interface PageToProcess {
  readonly fileId: FileId;
  readonly pageId: PageId;
  readonly pageNumber: number;
  readonly documentId: DocumentId;
  readonly documentType: DocumentType;
  readonly source: PageSource;
}

/** C8: uploads, pages and the deletion of originals (FR2.3, FR4.4). */
export interface DocumentIntake extends SessionDataOwner {
  /**
   * Errors: BILL_STAGE_REQUIRED, LIMIT_FILES, LIMIT_FILE_SIZE, ALREADY_UPLOADED (with the
   * existing `fileId`), REPLACEMENT_NOT_ONE_PAGE, NOT_FOUND (CN-DI2).
   */
  announceFile(input: AnnounceFileInput): Promise<Result<{ fileId: FileId; chunkSize: number }>>;
  /** Every file not removed, without names, so a reloaded screen shows what arrived (BR3.9, CN-DI2). */
  listFiles(sessionId: SessionId): Promise<Result<FileListing>>;
  /**
   * Removes a file in any state: every stored byte is deleted and it stops counting in the
   * limits; a second call answers success (BR8.3, BR3.10, CN-DI2). C1's DELETE maps to it.
   */
  removeFile(input: FileRefInput): Promise<Result<{ removed: true }>>;
  receivedOffset(input: FileRefInput): Promise<Result<{ offset: number }>>;
  /** Errors: UPLOAD_OFFSET_MISMATCH. */
  appendChunk(input: AppendChunkInput): Promise<Result<void>>;
  /**
   * Answers as `appendChunk` would for a chunk with these first bytes and this length, storing no
   * bytes: the chunk route asks it before `lockAnswers` (session-privacy R-12). An unsupported
   * format marks the file refused, as `appendChunk` does. Errors: SESSION_INVALID, NOT_FOUND,
   * UPLOAD_OFFSET_MISMATCH, VALIDATION_FAILED, UNSUPPORTED_FORMAT, STORE_UNAVAILABLE.
   */
  checkChunk(input: CheckChunkInput): Promise<Result<void>>;
  /** Errors: CHECKSUM_MISMATCH, LIMIT_PAGES, PASSWORD_REQUIRED. */
  completeFile(input: FileRefInput): Promise<Result<void>>;
  /**
   * Errors: PASSWORD_WRONG (with `attemptsLeft`), PASSWORD_ATTEMPTS_USED after the fifth wrong
   * password, VALIDATION_FAILED when the file is not waiting for one (BR5.1 to BR5.3, CN-DI2).
   * The password is used once, never stored or logged (NFR8.4).
   */
  unlockPdf(input: UnlockPdfInput): Promise<Result<void>>;
  /**
   * Sets a family's type on the file, or on every photo of its document for scope `document`
   * (BR6.4). Errors: NOT_FOUND for a removed or refused file, VALIDATION_FAILED for scope
   * `document` on a PDF.
   */
  setDocumentType(input: SetDocumentTypeInput): Promise<Result<void>>;
  /** Keep on the not-a-hospital-document prompt (BR6.5, CN-DI2). Errors: NOT_FOUND. */
  keepFile(input: FileRefInput): Promise<Result<void>>;
  /** For case-processing before every `buildBillModel` (BR11.1, CN-DI2). */
  billModelInputs(sessionId: SessionId): Promise<Result<BillModelInputs>>;
  /** For case-processing after the bill-model step; the lists replace the earlier ones (W11). */
  recordBillModelResults(input: RecordBillModelResultsInput): Promise<Result<void>>;
  setBillStage(input: SetBillStageInput): Promise<Result<void>>;
  checklist(sessionId: SessionId): Promise<Result<Checklist>>;
  pagesToProcess(sessionId: SessionId): Promise<Result<PageToProcess[]>>;
  /** For case-processing only. */
  pageImage(input: PageRefInput): Promise<Result<Uint8Array>>;
  /**
   * For case-processing, once per page after the read step (W9, BR7.1; replaces
   * `recordPageQuality`, CN-DI2). Errors: NOT_FOUND for a page not in the session,
   * VALIDATION_FAILED once the page's part is no longer held.
   */
  recordReadResults(input: RecordReadResultsInput): Promise<Result<void>>;
  /**
   * The family goes on without a better copy of an unreadable or failed page (BR7.7, CN-DI2).
   * Errors: NOT_FOUND, VALIDATION_FAILED when no re-upload was asked for the page.
   */
  skipReupload(input: SkipReuploadInput): Promise<Result<void>>;
  /** After reading, success or failure (FR2.3, BR7, BR10.2). */
  releaseOriginal(input: FileRefInput): Promise<Result<{ deleted: true }>>;
  /**
   * The closed-beta reference codes not yet confirmed as shown (W14, BR8.5; CN-DI2). Empty outside
   * the closed beta. Errors: SESSION_INVALID once the session's deletion has started.
   */
  betaReferenceCodes(sessionId: SessionId): Promise<Result<BetaReferenceCodes>>;
  /**
   * Clears the codes family-ui showed (W14, BR8.5; CN-DI2); a code not held is ignored, so a
   * retried call answers the same.
   */
  confirmBetaReferenceCodesShown(input: ConfirmBetaReferenceCodesShownInput): Promise<Result<void>>;
  /**
   * Marks the session the external probe started through the probe route (R-06; CN-DI2): its calls
   * are labelled `probe` and left out of the good-call ratio. Idempotent.
   */
  markProbeSession(sessionId: SessionId): Promise<Result<void>>;
}

// ---------- C9 case-processing ----------

/** Input of `startJob` (C9 case-processing), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type StartJobInput = In<typeof Ops.StartJobInput>;
/**
 * What `preparationStatus` answers (C9 case-processing; session-privacy CN-SP10), derived from its
 * schema (NFR7.1): `preparing` as `isPreparing`, and when preparation last ended.
 */
export type PreparationStatus = z.output<typeof Ops.PreparationStatus>;

/** C9: the coordinator and worker (ADR-003). */
export interface CaseProcessing extends SessionDataOwner {
  /**
   * Queues the first run, or a follow-up for a change. A change while a job is queued or running
   * is held and answers the held job's ID (change note CN-CP2). Errors (CN-CP4): VALIDATION_FAILED
   * (bad input, or nothing to read), SESSION_INVALID (the session's deletion has started),
   * JOB_RUNNING (only a first start from `read` with no file while a job is queued or running),
   * STORE_UNAVAILABLE (including `pagesToProcess`'s) and INTERNAL.
   */
  startJob(input: StartJobInput): Promise<Result<{ jobId: JobId }>>;
  /**
   * Queues a run from the latest failed or timed-out job's retry start (BR2.6, BR2.9). Errors
   * (CN-CP4): NOT_FOUND (no job), JOB_RUNNING (a job is queued, running or held),
   * VALIDATION_FAILED (nothing to retry), SESSION_INVALID, STORE_UNAVAILABLE and INTERNAL.
   */
  retryJob(sessionId: SessionId): Promise<Result<{ jobId: JobId }>>;
  progress(sessionId: SessionId): Promise<Result<Progress>>;
  /** Pauses the idle timer while a report is being prepared (D-US13). */
  isPreparing(sessionId: SessionId): Promise<Result<boolean>>;
  /**
   * `preparing` as `isPreparing`, and when preparation last ended (`SessionProcessing.idleSince`),
   * absent while preparing or when no job ever ran; writes nothing (session-privacy CN-SP10).
   * session-privacy's idle clock uses it instead of `isPreparing`. Errors: VALIDATION_FAILED,
   * STORE_UNAVAILABLE, INTERNAL.
   */
  preparationStatus(sessionId: SessionId): Promise<Result<PreparationStatus>>;
  cancel(sessionId: SessionId): Promise<Result<void>>;
  /** Worker start-up wiring (D-CD9); refuses a bad interval or a duplicate name (BR6.1). */
  registerScheduledJob(job: ScheduledJob): Promise<Result<void>>;
}

// ---------- C10 bill-analysis ----------

/** Input of `readPage` (C10 bill-analysis), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type ReadPageInput = In<typeof Ops.ReadPageInput>;
/** Input of `buildBillModel` (C10 bill-analysis), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type BuildBillModelInput = In<typeof Ops.BuildBillModelInput>;
/** Input of `applyCaseConfirmation` (C10 bill-analysis), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type ApplyCaseConfirmationInput = In<typeof Ops.ApplyCaseConfirmationInput>;
/** Input of `applyLineCorrection` (C10 bill-analysis), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type ApplyLineCorrectionInput = In<typeof Ops.ApplyLineCorrectionInput>;
/** Input of `runChecks` (C10 bill-analysis), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type RunChecksInput = In<typeof Ops.RunChecksInput>;
/** Input of `runChecksOnLabelled` (C10 bill-analysis), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type RunChecksOnLabelledInput = In<typeof Ops.RunChecksOnLabelledInput>;

/** The answer of `runChecks` (C10), derived from its schema (NFR7.1; change note CN-CP1). */
export type RunChecksAnswer = z.output<typeof Ops.RunChecksAnswer>;

/**
 * The answer of `buildBillModel` (C10). Change note CN-DI1 adds the duplicate page pairs (the page
 * read first is kept) and the files of bill documents marked summary-only.
 */
export interface BuildBillModelAnswer {
  readonly caseId: CaseId;
  readonly consistencyIssues: ConsistencyIssue[];
  readonly duplicatePages: DuplicatePagePair[];
  readonly summaryBillFileIds: FileId[];
}

/** C10: reading, the bill model and the checks. */
export interface BillAnalysis extends SessionDataOwner {
  /** Errors: READ_FAILED. */
  readPage(input: ReadPageInput): Promise<Result<ExtractionResult>>;
  /** Records the snapshot's versions (BR8.1). */
  buildBillModel(input: BuildBillModelInput): Promise<Result<BuildBillModelAnswer>>;
  applyCaseConfirmation(input: ApplyCaseConfirmationInput): Promise<Result<void>>;
  applyLineCorrection(
    input: ApplyLineCorrectionInput,
  ): Promise<Result<{ correctionId: CorrectionId }>>;
  /**
   * Deterministic for the same lines and snapshot (NFR6). The answer carries the run's `purpose`
   * (change note CN-CP1), the value bill-analysis decides and stores (its BR6.6).
   */
  runChecks(input: RunChecksInput): Promise<Result<RunChecksAnswer>>;
  runChecksOnLabelled(input: RunChecksOnLabelledInput): Promise<Result<CheckOutcome[]>>;
  viewCase(sessionId: SessionId): Promise<Result<CaseView>>;
  viewLines(sessionId: SessionId): Promise<Result<LinesView>>;
  /**
   * The case without identifiers, the checked lines, and the clinical summary as matched standard
   * names and not-on-list counts, never the strings as read (change note CN-30).
   */
  consentedExtract(
    sessionId: SessionId,
  ): Promise<
    Result<{ case: CaseView; lines: LineView[]; clinicalSummary: ConsentedClinicalSummary }>
  >;
  /**
   * The bill details a report needs (change note CN-20), for case-processing to pass to
   * findings-report: documents, totals as printed, the could-not-be-assessed amount and every
   * line as read. Never the patient name, UHID or other identifiers (NFR8.4).
   */
  reportDetails(sessionId: SessionId): Promise<Result<ReportBillDetailsInput>>;
}

/** Input of `checkLabelledBill` (C10 accuracy operations, CN-17), derived from its schema (NFR7.1). */
export type CheckLabelledBillInput = In<typeof Ops.CheckLabelledBillInput>;
/** Input of `readAccuracyPage` (C10 accuracy operations, CN-17), derived from its schema (NFR7.1). */
export type ReadAccuracyPageInput = In<typeof Ops.ReadAccuracyPageInput>;
/** Input of `isReaderApprovedForRealBills` (C10 accuracy operations, CN-17), derived from its schema (NFR7.1). */
export type ReaderApprovalInput = In<typeof Ops.ReaderApprovalInput>;
/** The answer of `readAccuracyPage` (CN-17). */
export type AccuracyPageReading = z.output<typeof Ops.AccuracyPageReading>;
/** The answer of `checkClasses` (CN-17, Q8 B). */
export type AccuracyCheckClasses = z.output<typeof Ops.AccuracyCheckClasses>;
/** A check class as `checkClasses` gives it (CN-17, Q8 B). */
export type AccuracyCheckClass = (typeof Ops.ACCURACY_CHECK_CLASSES)[number];
/** A reader tier an accuracy run may read on (CN-17); never the real-bill tier. */
export type AccuracyReaderTier = (typeof Ops.ACCURACY_READER_TIERS)[number];

/**
 * The reader the accuracy runner supplies (CN-17): its own reader processes, behind
 * bill-analysis's reader gateway, which checks every page and every answer. Its answer is never
 * trusted: the gateway parses it and refuses a reader it was not wired with.
 */
export interface AccuracyReaderEngine {
  readonly name: string;
  readPage(input: ReadAccuracyPageInput): Promise<Result<unknown>>;
}

/**
 * C10 accuracy operations (change note CN-17), for the offline accuracy runner (U12): the checks
 * on a labelled bill with no store or reader setup, one page read with a caller-supplied reader
 * returning the read lines, the approved-reader lookup for real bills, and each check's class from
 * bill-analysis's own check definitions (Q8 B). Additive: `BillAnalysis`
 * is unchanged.
 */
export interface BillAnalysisAccuracy {
  /** The same outcomes as `runChecksOnLabelled`. */
  checkLabelledBill(input: CheckLabelledBillInput): Promise<Result<CheckOutcome[]>>;
  /** Errors: VALIDATION_FAILED (no reader wired, or a refused page), READ_FAILED. */
  readAccuracyPage(input: ReadAccuracyPageInput): Promise<Result<AccuracyPageReading>>;
  /** True only when that exact reader version may read real bills (NFR9.1, NFR19.1). */
  isReaderApprovedForRealBills(input: ReaderApprovalInput): Promise<Result<{ approved: boolean }>>;
  /** Each check's class from bill-analysis's check definitions, sorted by check ID (Q8 B). */
  checkClasses(): Promise<Result<AccuracyCheckClasses>>;
}

// ---------- C11 findings-report ----------

/** Input of `buildFindings` (C11 findings-report), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type BuildFindingsInput = In<typeof Ops.BuildFindingsInput>;
/** Input of `buildReport` (C11 findings-report), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type BuildReportInput = In<typeof Ops.BuildReportInput>;
/** Input of `setMark` (C11 findings-report), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type SetMarkInput = In<typeof Ops.SetMarkInput>;
/** Input of `generateLetter` (C11 findings-report), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type GenerateLetterInput = In<typeof Ops.GenerateLetterInput>;
/** Input of `checkWording` (C11 findings-report), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type CheckWordingInput = In<typeof Ops.CheckWordingInput>;
/** Input of `reportContent` (C11 findings-report, CN-19), derived from its schema (NFR7.1). */
export type ReportContentInput = In<typeof Ops.ReportContentInput>;
/** Output of `buildFindings` (C11 findings-report, R-10), derived from its schema (NFR7.1). */
export type BuildFindingsOutput = In<typeof Ops.BuildFindingsOutput>;
/** The run a build is for (CN-19), derived from its schema (NFR7.1). */
export type BuildRun = In<typeof Ops.BuildRun>;

/** The result of the device-side wording check (CN-19): banned terms and withholding phrases. */
export interface CheckWordingResult {
  readonly passes: boolean;
  readonly problems: WordingProblem[];
}

/** C11: findings, the report and the wording guard (change note CN-19, R-10). */
export interface FindingsReport extends SessionDataOwner {
  /** Opens a new revision and builds its findings; returns the revision for `buildReport` (R-10). */
  buildFindings(input: BuildFindingsInput): Promise<Result<BuildFindingsOutput>>;
  /** Completes and publishes exactly the revision named (R-10). */
  buildReport(input: BuildReportInput): Promise<Result<{ reportId: ReportId; revision: number }>>;
  /** A count and topics plus the bill's own figures; no class or finding amount (D-US14, BR7.4). */
  firstLook(sessionId: SessionId): Promise<Result<FirstLook>>;
  reportContent(input: ReportContentInput): Promise<Result<ReportContent>>;
  setMark(input: SetMarkInput): Promise<Result<void>>;
  /** Returned, never stored (ADR-007). */
  generateLetter(input: GenerateLetterInput): Promise<Result<GeneratedLetter>>;
  /** Pure; family-ui also bundles it for the browser (CN-19, TS-9). */
  checkWording(input: CheckWordingInput): Promise<Result<CheckWordingResult>>;
  consentedExtract(sessionId: SessionId): Promise<Result<{ findings: ConsentedFinding[] }>>;
}

/** One finding as the classifier gives it (CN-22, CN-IF2): no wording, no session. */
export interface ClassifiedFinding {
  readonly checkId: CheckId;
  readonly groupKey: string;
  readonly findingClass: "likely-error" | "worth-asking" | "explained";
  readonly confidence: "high" | "medium" | "low";
  readonly route:
    | "ask-the-hospital"
    | "explained-no-billing-concern"
    | "complex-professional-advice"
    | "you-can-sort-this-out";
  readonly lineIds: readonly LineId[];
  /** The finding's money in paise: its line shares plus its unallocated difference (BR3.2). */
  readonly amount: number;
  readonly unallocatedDifference: number;
}

/** Input of the `FindingClassifier` (CN-22). */
export interface ClassifyInput {
  readonly outcomes: readonly CheckOutcome[];
  readonly billDetails: ReportBillDetailsInput;
  readonly snapshot: RuleSnapshot;
}

/**
 * The finding classifier the accuracy runner scores (change note CN-22, CN-IF2): the same
 * grouping, money, class and route logic as the findings build, with no wording, session or store.
 */
export interface FindingClassifier {
  classify(input: ClassifyInput): Promise<Result<{ findings: ClassifiedFinding[] }>>;
}

// ---------- C12 feedback-insights ----------

/** Input of `rateFinding` (C12 feedback-insights), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type RateFindingInput = In<typeof Ops.RateFindingInput>;
/** Input of `recordPlan` (C12 feedback-insights), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type RecordPlanInput = In<typeof Ops.RecordPlanInput>;
/** Input of `clearRating` (C12 feedback-insights, change note CN-26), derived from its schema (NFR7.1). */
export type ClearRatingInput = In<typeof Ops.ClearRatingInput>;

/**
 * What one store attempt answers (C12 `storeConsentedRecord`, change note CN-32): stored, or
 * nothing to store because no case was built (feedback-insights BR5.15).
 */
export type StoreConsentedRecordOutput =
  { readonly stored: true } | { readonly stored: false; readonly reason: "nothing-to-store" };

/** C12: ratings, plans, the interest total and consented records. */
export interface FeedbackInsights extends SessionDataOwner {
  rateFinding(input: RateFindingInput): Promise<Result<void>>;
  /** Removes the session's rating of the finding; succeeds whether or not one existed (CN-26). */
  clearRating(input: ClearRatingInput): Promise<Result<void>>;
  recordPlan(input: RecordPlanInput): Promise<Result<void>>;
  /** Counted once per session. */
  addInsuranceInterest(sessionId: SessionId): Promise<Result<{ counted: boolean }>>;
  /** Errors: STORE_FAILED. Called only by session-privacy's endSession (CN-32). */
  storeConsentedRecord(sessionId: SessionId): Promise<Result<StoreConsentedRecordOutput>>;
  /** Counts only, threshold of 5 (CN-28). Called only by test-set-quality after its staff check. */
  groupedRatings(): Promise<Result<GroupedRatings>>;
  /** The consented-record deletion: 90 days from the storing hour, every minute (CN-24, D-CD9). */
  readonly deletionJob: ScheduledJob;
}

// ---------- C13 rules-access ----------

/** Input of `snapshotAt` (C13 rules-access), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type SnapshotAtInput = In<typeof Ops.SnapshotAtInput>;
/** Input of `grievanceTimelines` (C13 rules-access), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type GrievanceTimelinesInput = In<typeof Ops.GrievanceTimelinesInput>;
/** One edit inside a change set (C13), derived from its schema (NFR7.1). */
export type ItemEditInput = In<typeof Ops.ItemEditInput>;
/** Input of `proposeChange` (C13 rules-access), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type ProposeChangeInput = In<typeof Ops.ProposeChangeInput>;
/** Input of `approveChange` (C13 rules-access), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type ApproveChangeInput = In<typeof Ops.ApproveChangeInput>;
/** Input of `withdrawChange` (C13 rules-access), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type WithdrawChangeInput = In<typeof Ops.WithdrawChangeInput>;
/** Input of `setCheckLive` (C13 rules-access), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type SetCheckLiveInput = In<typeof Ops.SetCheckLiveInput>;
/** Input of `promotionBasis` (C13 additive, CN-44), derived from its schema (NFR7.1). */
export type PromotionBasisInput = In<typeof Ops.PromotionBasisInput>;
/** What `promotionBasis` answers (C13 additive, CN-44; test-set-quality BR8.11, RF1 A). */
export type PromotionBasis = In<typeof Ops.PromotionBasis>;
/** Input of `checkAccess` (C13 additive, CN-TQ5; CN-43), derived from its schema (NFR7.1). */
export type CheckAccessInput = In<typeof Ops.CheckAccessInput>;
/** Input of `switchCheckState` (C13 rules-access; CN-16), derived from its schema (NFR7.1). */
export type SwitchCheckStateInput = In<typeof Ops.SwitchCheckStateInput>;
/** Input of `syncDeclarations` (C13 rules-access; CN-16), derived from its schema (NFR7.1). */
export type SyncDeclarationsInput = In<typeof Ops.SyncDeclarationsInput>;
/** A warning given with an accepted proposal (CN-16; BR4.8): a change to a live check that keeps it live. */
export interface ProposalWarning {
  readonly code: "live-threshold-change";
  readonly checkId: CheckId;
  readonly promotionRecordId: PromotionId;
}
/** Input of `signIn` (C13 rules-access), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type SignInInput = In<typeof Ops.SignInInput>;
/** Input of `resolveStaffSession` (C13 additive, CN-IU1), derived from its schema (NFR7.1). */
export type ResolveStaffSessionInput = In<typeof Ops.ResolveStaffSessionInput>;
/** What `resolveStaffSession` answers for a signed-in staff member (CN-IU1). */
export interface ResolvedStaffSession {
  readonly staffId: StaffId;
  readonly staffSessionId: StaffSessionId;
  readonly displayName: string;
  readonly roles: readonly StaffRole[];
}
/** Input of `signOut` (C13 rules-access), derived from its schema (NFR7.1). */
export type SignOutInput = In<typeof Ops.SignOutInput>;
/** A staff role (FR15.2), derived from its schema (NFR7.1). */
export type StaffRole = In<typeof Ops.StaffRole>;
/** Input of `requireRole` (C13 rules-access), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type RequireRoleInput = In<typeof Ops.RequireRoleInput>;
/** Input of `logAccess` (C13 rules-access), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type LogAccessInput = In<typeof Ops.LogAccessInput>;
/** Input of `authorize` (C13 rules-access): the role check and the access-log entry in one call (CN-13). */
export type AuthorizeInput = In<typeof Ops.AuthorizeInput>;
/** Input of `exportSnapshotFile` (C13 rules-access), derived from its schema (NFR7.1). */
export type ExportSnapshotFileInput = In<typeof Ops.ExportSnapshotFileInput>;
/** Input of a C13 list operation (C13 rules-access), derived from its schema (NFR7.1). */
export type ListInput = In<typeof Ops.ListInput>;
/** Input of `listItems` with the `list` filter (C13; CN-IU8), derived from its schema (NFR7.1). */
export type ListItemsInput = In<typeof Ops.ListItemsInput>;
/** Input of `readChange` (C13 additive, CN-IU4), derived from its schema (NFR7.1). */
export type ReadChangeInput = In<typeof Ops.ReadChangeInput>;
/** Input of `readLabellingSettings` (C13 additive, CN-IU5), derived from its schema (NFR7.1). */
export type ReadLabellingSettingsInput = In<typeof Ops.ReadLabellingSettingsInput>;
/**
 * The revision an edit replaces or ends, as `readChange` answers it (CN-IU4): its value and
 * provenance. Absent for an `add`.
 */
export interface ChangeEditBefore {
  readonly revision: number;
  readonly ended: boolean;
  readonly value: Record<string, unknown>;
  readonly source: string;
  readonly effectiveFrom: string;
  readonly owner: StaffId;
  readonly reviewDate: string;
}
/** One edit of a change as `readChange` answers it (CN-IU4). */
export interface ChangeEdit {
  /** The edit's position in the change, from 0, as refusal problems name it (BR2.3). */
  readonly position: number;
  readonly targetType: string;
  readonly targetKey: string;
  readonly operation: "add" | "replace" | "end";
  readonly beforeRevision?: number;
  readonly before?: ChangeEditBefore;
  /** The proposed value and provenance, as sent (absent for an `end`). */
  readonly after?: Record<string, unknown>;
  readonly endOn?: string;
}
/** What `readChange` answers (CN-IU4): the change as `listChanges` lists it, and a page of edits. */
export interface ChangeDetail {
  readonly change: Record<string, unknown>;
  readonly edits: readonly ChangeEdit[];
  /** The `after` cursor of the next page of edits, when there is one. */
  readonly next?: string;
}
/** Input of the account operations that name an account (C13), derived from its schema (NFR7.1). */
export type AccountRefInput = In<typeof Ops.AccountRefInput>;
/** Input of `addAccount` (C13), derived from its schema (NFR7.1). */
export type AddAccountInput = In<typeof Ops.AddAccountInput>;
/** Input of `setRoles` (C13), derived from its schema (NFR7.1). */
export type SetRolesInput = In<typeof Ops.SetRolesInput>;

/** `pinSnapshot` answers the snapshot and whether the one-hour fallback supplied it (CN-13; reliability design 1). */
export interface PinnedSnapshot {
  readonly snapshot: RuleSnapshot;
  readonly usedFallback: boolean;
}

/** One page of a C13 list operation: rows and the keyset cursor for the next page, when there is one. */
export interface Page<T> {
  readonly rows: readonly T[];
  readonly next?: string;
}

/** C13: the rule library, staff sign-in and roles (reshaped by change note CN-13). */
export interface RulesAccess {
  /** Never writes. Errors: NOT_FOUND (no approved version yet, or labelling settings not set), STORE_UNAVAILABLE. */
  pinSnapshot(): Promise<Result<PinnedSnapshot>>;
  /** Rebuilds the same content for the same label. Errors: VALIDATION_FAILED, NOT_FOUND. */
  snapshotAt(input: SnapshotAtInput): Promise<Result<RuleSnapshot>>;
  /** Ops only; logged first. Errors: ROLE_DENIED, STEP_UP_REQUIRED. */
  exportSnapshotFile(input: ExportSnapshotFileInput): Promise<Result<Uint8Array>>;
  /** Errors: SCHEMA_VERSION_UNKNOWN, UNLISTED_FIELD, VALIDATION_FAILED. */
  loadSnapshotFile(file: Uint8Array): Promise<Result<RuleSnapshot>>;
  /** Errors: NOT_FOUND. */
  grievanceTimelines(
    input: GrievanceTimelinesInput,
  ): Promise<Result<readonly { step: string; days: number }[]>>;
  /**
   * A refusal for bad edits also carries `problems`: up to 100 failing edits by position (BR2.3).
   * Errors: MISSING_PROVENANCE, VALIDATION_FAILED, UNLISTED_FIELD, PROMOTION_REQUIRED, ROLE_DENIED.
   */
  proposeChange(
    input: ProposeChangeInput,
  ): Promise<Result<{ changeId: ChangeId; warnings?: ProposalWarning[] }>>;
  /** Errors: NOT_APPROVED, MISSING_PROVENANCE, STEP_UP_REQUIRED, LIBRARY_BUSY. */
  approveChange(input: ApproveChangeInput): Promise<Result<{ ruleLibraryVersion: string }>>;
  withdrawChange(input: WithdrawChangeInput): Promise<Result<void>>;
  /**
   * Answers the version it published (Q15). Errors: PROMOTION_REQUIRED, ROLE_DENIED,
   * STEP_UP_REQUIRED, LIBRARY_CHANGED (the version in force is not `expectedVersionInForce`,
   * compared inside the library lock; CN-TQ6, CN-45), LIBRARY_BUSY, NOT_FOUND.
   */
  setCheckLive(input: SetCheckLiveInput): Promise<Result<{ ruleLibraryVersion: string }>>;
  /**
   * The library facts a promotion needs, from one store read (CN-44; test-set-quality BR8.11).
   * `changedSinceRun` is true only when a version published after `sinceVersion` holds a change of
   * a kind other than `promotion` (RF1 A). Errors: NOT_FOUND (no version yet, the check has no
   * stored row, or `sinceVersion` is not a published version), STORE_UNAVAILABLE.
   */
  promotionBasis(input: PromotionBasisInput): Promise<Result<PromotionBasis>>;
  /** "Switch now" (CN-16; BR4.6): proposed and approved at once. Errors: PROMOTION_REQUIRED, ROLE_DENIED, STEP_UP_REQUIRED. */
  switchCheckState(input: SwitchCheckStateInput): Promise<Result<{ ruleLibraryVersion: string }>>;
  /** The declaration sync (CN-16; BR4.2, BR4.3): its own version, or none when nothing differs. */
  syncDeclarations(
    input: SyncDeclarationsInput,
  ): Promise<
    Result<{ added: number; retired: number; revived: number; ruleLibraryVersion?: string }>
  >;
  /** Lists of the library for the internal tools (ops and domain admin). */
  listChecks(input: ListInput): Promise<Result<Page<Record<string, unknown>>>>;
  listChanges(input: ListInput): Promise<Result<Page<Record<string, unknown>>>>;
  /** Reference items; with `list`, only that list's items (CN-IU8). Errors: VALIDATION_FAILED. */
  listItems(input: ListItemsInput): Promise<Result<Page<Record<string, unknown>>>>;
  listOverdue(input: ListInput): Promise<Result<Page<Record<string, unknown>>>>;
  /** One change and a page of its edits with before values (CN-IU4). Errors: NOT_FOUND, ROLE_DENIED. */
  readChange(input: ReadChangeInput): Promise<Result<ChangeDetail>>;
  /** Catalogue entries, latest revision each, 200 a page (CN-IU5; domain admin). Errors: ROLE_DENIED. */
  listCatalogueEntries(input: ListInput): Promise<Result<Page<Record<string, unknown>>>>;
  /**
   * The labelling settings in force, with provenance and revision (CN-IU5; domain admin). Errors:
   * NOT_FOUND (never set), ROLE_DENIED.
   */
  readLabellingSettings(
    input: ReadLabellingSettingsInput,
  ): Promise<Result<Record<string, unknown>>>;
  /** Errors: NOT_SIGNED_IN. */
  signIn(
    input: SignInInput,
  ): Promise<Result<{ staffId: StaffId; staffSessionId: StaffSessionId; roles: StaffRole[] }>>;
  signOut(input: SignOutInput): Promise<Result<void>>;
  /**
   * The staff member behind an `hbc_staff` cookie, for internal-ui's page guard only (CN-IU1). It
   * touches the 30-minute idle clock like any API request and writes no access-log entry, because no
   * data is read. Errors: NOT_SIGNED_IN (no cookie, or the session is unknown, ended, idle, expired
   * or its account inactive), STORE_UNAVAILABLE (the session could not be checked).
   */
  resolveStaffSession(input: ResolveStaffSessionInput): Promise<Result<ResolvedStaffSession>>;
  /** Errors: ROLE_DENIED. */
  requireRole(input: RequireRoleInput): Promise<Result<void>>;
  /** Errors: STORE_UNAVAILABLE (the action is then refused, BR11.2). */
  logAccess(input: LogAccessInput): Promise<Result<void>>;
  /**
   * Role check and access-log entry in one call, before any data is read (BR11.1). With `stepUp`,
   * a second factor within that window is also required (CN-TQ5, CN-43). Errors: ROLE_DENIED,
   * STEP_UP_REQUIRED (no entry written), NOT_SIGNED_IN, STORE_UNAVAILABLE.
   */
  authorize(input: AuthorizeInput): Promise<Result<void>>;
  /**
   * The checks of `authorize` with no access-log entry (CN-TQ5, CN-43): only for test-set-quality's
   * export parts 2 onwards and its export state read. Errors: ROLE_DENIED, STEP_UP_REQUIRED,
   * NOT_SIGNED_IN, STORE_UNAVAILABLE.
   */
  checkAccess(input: CheckAccessInput): Promise<Result<void>>;
  addAccount(input: AddAccountInput): Promise<Result<{ accountId: StaffId }>>;
  setRoles(input: SetRolesInput): Promise<Result<void>>;
  deactivateAccount(input: AccountRefInput): Promise<Result<void>>;
  activateAccount(input: AccountRefInput): Promise<Result<void>>;
  /** Anonymises a deactivated account (CN-16; NFR8.3). Errors: ROLE_DENIED, STEP_UP_REQUIRED, VALIDATION_FAILED, NOT_FOUND. */
  anonymiseAccount(input: AccountRefInput): Promise<Result<void>>;
  listAccounts(input: ListInput): Promise<Result<Page<Record<string, unknown>>>>;
  readAccessLog(input: ListInput): Promise<Result<Page<Record<string, unknown>>>>;
}

// ---------- C14 test-set-quality ----------

/** Input of `registerTestBill` (C14 test-set-quality), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type RegisterTestBillInput = In<typeof Ops.RegisterTestBillInput>;
/** Input of `submitLabels` (C14 test-set-quality), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type SubmitLabelsInput = In<typeof Ops.SubmitLabelsInput>;
/** Input of `reconcile` (C14 test-set-quality), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type ReconcileInput = In<typeof Ops.ReconcileInput>;
/** Input of `withdraw` (C14 test-set-quality), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type WithdrawInput = In<typeof Ops.WithdrawInput>;
/** Input of `importAccuracyRun` (C14 test-set-quality), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type ImportAccuracyRunInput = In<typeof Ops.ImportAccuracyRunInput>;
/** Input of `promote` (C14 test-set-quality), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type PromoteInput = In<typeof Ops.PromoteInput>;
/** Input of `dashboard` (C14 test-set-quality), derived from its schema in contracts/server/schemas/operations.ts (NFR7.1). */
export type DashboardInput = In<typeof Ops.DashboardInput>;
/** Input of the C14 reads that name one accuracy run (CN-39). */
export type AccuracyRunRefInput = In<typeof Ops.AccuracyRunRefInput>;
/** Input of `readPromotion` (C14 additive, CN-39). */
export type PromotionRefInput = In<typeof Ops.PromotionRefInput>;
/** Input of `startExport` (C14 additive, CN-39, CN-TQ2). */
export type StartExportInput = In<typeof Ops.StartExportInput>;
/** Input of `readExport` (C14 additive, CN-39, CN-TQ2). */
export type ExportRefInput = In<typeof Ops.ExportRefInput>;
/** Input of `readExportPart` (C14 additive, CN-39, CN-TQ2). */
export type ExportPartInput = In<typeof Ops.ExportPartInput>;

/** A check's class (contracts CheckDeclaration.checkClass, CN-46): it sets the precision target (BR8.4). */
export type TestSetCheckClass = "likely-error" | "worth-asking" | "no-class";

/** One imported accuracy run as staff see it (BR7.5; AC9.3.2): IDs and scores only. */
export interface AccuracyRunSummary {
  readonly accuracyRunId: AccuracyRunId;
  readonly runId: string;
  readonly ranAt: string;
  readonly ruleLibraryVersion: string;
  readonly serviceApproved: boolean;
  readonly bills: number;
  readonly realBills: number;
  readonly lineAccuracyPdf: number;
  readonly lineAccuracyPhoto: number;
  readonly checksMeasured: number;
  readonly importedBy: StaffId;
  readonly importedAt: string;
  /** The run's bills that have since been withdrawn (BR6.7, AC9.3.2); the scores are never changed. */
  readonly withdrawnSince: number;
}

/** One imported run in detail: the summary plus its per-check scores. */
export interface AccuracyRunDetail extends AccuracyRunSummary {
  readonly perCheck: readonly {
    readonly checkId: CheckId;
    readonly billsWithError: number;
    readonly billsWithout: number;
    readonly precision: number;
    readonly missedIssueRate: number;
  }[];
}

/** Why a promotion gate refused (BR8.2 to BR8.10), in the order the gate checks them. */
export type PromotionShortfallKind =
  | "library-changed-since-run"
  | "newer-run-exists"
  | "no-real-bills"
  | "already-live"
  | "not-measured"
  | "bills-with-error"
  | "bills-without"
  | "precision";

/** One shortfall of a refused promotion (BR8.6): counts and fractions only, never bill content. */
export interface PromotionShortfall {
  readonly kind: PromotionShortfallKind;
  readonly measured?: number;
  readonly required?: number;
}

/** A promotion record as staff see it (entities.md PromotionRecord; BR6.7, AC9.3.3). */
export interface PromotionView {
  readonly promotionId: PromotionId;
  readonly checkId: CheckId;
  readonly accuracyRunId: AccuracyRunId;
  readonly ruleLibraryVersion: string;
  readonly realBillsInRun: number;
  readonly checkClass: TestSetCheckClass;
  readonly target: number;
  readonly billsWithError: number;
  readonly billsWithout: number;
  readonly measuredPrecision: number;
  readonly state: "pending" | "applied" | "failed";
  readonly failureCode?: string;
  readonly promotedBy: StaffId;
  readonly requestedAt: string;
  readonly settledAt?: string;
  /** How many of the run's bills have since been withdrawn (BR6.7); the record's counts stand. */
  readonly withdrawnSince: number;
}

/** One reading figure of the dashboard (BR9.1, BR9.4): the newest run, the one before and a trend. */
export interface DashboardFigure {
  readonly latest: number;
  readonly previous?: number;
  /** Up to 10 runs, newest first. */
  readonly trend: readonly { readonly accuracyRunId: AccuracyRunId; readonly value: number }[];
  readonly target: number;
  /** Below the target (0.95 PDF, 0.90 photo, or the check's precision target; BR9.4). */
  readonly flagged: boolean;
}

/** One check's precision on the dashboard (BR9.1, BR9.4). */
export interface DashboardCheck extends DashboardFigure {
  readonly checkId: CheckId;
  readonly checkClass: TestSetCheckClass;
  readonly billsWithError: number;
  readonly billsWithout: number;
  readonly missedIssueRate: number;
}

/** The ratings part of the dashboard (BR9.5): as `groupedRatings` answered, or unavailable. */
export type DashboardRatings =
  | { readonly state: "available"; readonly ratings: GroupedRatings }
  | { readonly state: "unavailable" };

/** What `dashboard` answers (C14, CN-39; BR9.1 to BR9.5), typed in place of a record. */
export type TestSetDashboard =
  | {
      readonly state: "no-run-yet";
      readonly ratings: DashboardRatings;
      readonly pendingPromotions: readonly PromotionView[];
    }
  | {
      readonly state: "runs";
      readonly latestRun: AccuracyRunSummary;
      readonly readingPdf: DashboardFigure;
      readonly readingPhoto: DashboardFigure;
      /** Weighted by bills with the error (BR9.3); absent when no check has such a bill: "not measured". */
      readonly missedIssueRate?: number;
      readonly checks: readonly DashboardCheck[];
      /** The newest run's coverage counts, as the result file gave them (C5). */
      readonly coverage: AccuracyRunResult["coverage"];
      /** Up to 10 runs, newest first, each with its withdrawn bills (BR6.7). */
      readonly runs: readonly AccuracyRunSummary[];
      readonly pendingPromotions: readonly PromotionView[];
      readonly ratings: DashboardRatings;
    };

/** The state of an export archive as its building account sees it (security-design section 6; R-13). */
export interface ExportView {
  readonly exportId: ExportId;
  readonly state:
    "building" | "ready" | "withdrawn" | "downloaded" | "expired" | "deleted" | "failed";
  readonly bills: number;
  readonly sizeBytes?: number;
  readonly partCount?: number;
  readonly sha256?: string;
  readonly expiresAt?: string;
  readonly partsServed: readonly number[];
}

/** One served export part (CN-TQ2): bytes of `exports/<exportId>/<readyGeneration>.tar`. */
export interface ExportPartFile {
  readonly bytes: Uint8Array;
  readonly part: number;
  readonly partCount: number;
  /** Records the part as served; the route calls it only after the whole part was sent (R-14). */
  readonly onComplete: () => Promise<void>;
}

/** Input of `registerSyntheticSet` (C14 additive, CN-39). */
export type RegisterSyntheticSetInput = In<typeof Ops.RegisterSyntheticSetInput>;
/** Input of `recordResidencyDecision` (C14 additive, CN-39). */
export type RecordResidencyDecisionInput = In<typeof Ops.RecordResidencyDecisionInput>;
/** Input of `createUpload` (C14 additive, CN-39). */
export type CreateUploadInput = In<typeof Ops.CreateUploadInput>;
/** Input of `putChunk` (C14 additive, CN-39). */
export type PutChunkInput = In<typeof Ops.PutChunkInput>;
/** Input of `completeUpload` (C14 additive, CN-39). */
export type CompleteUploadInput = In<typeof Ops.CompleteUploadInput>;
/** Input of `confirmIdentifierCheck` (C14 additive, CN-39). */
export type IdentifierCheckInput = In<typeof Ops.IdentifierCheckInput>;
/** Input of the C14 reads that name one bill. */
export type TestBillRefInput = In<typeof Ops.TestBillRefInput>;
/** Input of `saveLabelDraft` (C14 additive, CN-IU3). */
export type SaveLabelDraftInput = In<typeof Ops.SaveLabelDraftInput>;
/** A label draft in its loose shape (CN-IU3). */
export type LabelDraft = z.output<typeof Ops.LabelDraft>;
/** Input of the C14 list of test bills. */
export type ListTestBillsInput = In<typeof Ops.ListTestBillsInput>;
/** Input of `readPage` (C14 additive). */
export type ReadTestPageInput = In<typeof Ops.ReadTestPageInput>;
/** Input of the C14 reads that name no bill. */
export type TestSetStaffInput = In<typeof Ops.TestSetStaffInput>;
/** Input of `withdrawByReferenceCode` (C14 additive, CN-39). */
export type WithdrawByReferenceCodeInput = In<typeof Ops.WithdrawByReferenceCodeInput>;
/** Input of `completeRedaction` (C14 additive, CN-39). */
export type CompleteRedactionInput = In<typeof Ops.CompleteRedactionInput>;

/** What a withdrawal answers (BR6.3; AC9.3.2): staff tell the contributor when backups expire. */
export interface WithdrawalAnswer {
  readonly withdrawalId: string;
  readonly testBillId: TestBillId;
  /** When the last backup that may hold the bill expires: 30 days after the request. */
  readonly backupExpiresAt: string;
}

/** One beta original awaiting redaction, as the quarantine list shows it (BR2.5): no content. */
export interface QuarantinedBill {
  readonly testBillId: TestBillId;
  readonly fileFormat: "pdf" | "png" | "jpeg";
  readonly pageCount: number;
  readonly storedAt: string;
  readonly deleteBy: string;
}
/** The seven coverage attributes of a test bill (BR1.4). */
export type TestBillCoverage = z.output<typeof Ops.TestBillCoverage>;

/** One test bill as a list or detail answers it: IDs, source, state and coverage labels only. */
export interface TestBillSummary {
  readonly testBillId: TestBillId;
  readonly source: "consented" | "synthetic" | "beta";
  readonly state: "awaiting-redaction" | "awaiting-check" | "in-set" | "withdrawn";
  readonly coverage: TestBillCoverage;
  readonly registeredAt: string;
  /** Page numbers of the bill's redacted pages, in order (detail only). */
  readonly pages?: readonly number[];
  /**
   * The caller's labelling status (internal-ui CN-IU7): whether they and whether the other person
   * have submitted a label. Never who the other labeller is, never a label value. List rows only.
   */
  readonly labelling?: { readonly ownSubmitted: boolean; readonly otherSubmitted: boolean };
}

/** The coverage report (BR9.6): in-set bills against the 300 to 500 target and by label. */
export interface CoverageReport {
  readonly inSet: number;
  readonly floor: 300;
  readonly ceiling: 500;
  readonly byLabel: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

/** The residency decision as staff read it (BR10.1): whether one is in force, and its record. */
export interface ResidencyDecisionView {
  readonly inForce: boolean;
  readonly decidedOn?: string;
  readonly summary?: string;
  readonly whereRecorded?: string;
  readonly recordedAt?: string;
}

/** A page picture to serve (security-design.md section 5): never the uploaded file name. */
export interface TestPageFile {
  readonly bytes: Uint8Array;
  readonly contentType: "image/png" | "image/jpeg";
  readonly filename: string;
}

/** One labeller's label as stored (entities.md Label), with the unit-set line IDs. */
export interface StoredLabelView {
  readonly labeller: StaffId;
  readonly labelledBill: Readonly<Record<string, unknown>>;
  readonly pageLines: readonly {
    readonly pageNumber: number;
    readonly lines: readonly {
      readonly lineId: LineId;
      readonly cells: readonly { readonly field: string; readonly text: string }[];
      readonly features: readonly string[];
    }[];
  }[];
  readonly issueLabels: readonly {
    readonly checkId: CheckId;
    readonly lineIds: readonly LineId[];
  }[];
  readonly submittedAt: string;
  readonly frozen: boolean;
}

/** What a labeller sees before labelling (BR4.3, BR4.4): pages, coverage and their own label only. */
export interface LabellingData {
  readonly testBillId: TestBillId;
  readonly coverage: TestBillCoverage;
  readonly pages: readonly number[];
  readonly ownLabel?: StoredLabelView;
  readonly otherSubmitted: boolean;
}

/**
 * The caller's own label draft (CN-IU3): only its author ever reads it (FR16.7). `revision` is `0`
 * and `draft` absent when the caller has no draft, so the page's first save is create-only.
 */
export interface LabelDraftView {
  readonly revision: number;
  readonly savedAt?: string;
  readonly draft?: LabelDraft;
}

/** One difference between the two labels (BR5.1), keyed as a settlement names it. */
export interface LabelDifference {
  readonly differenceKey: string;
  readonly kind: "cell" | "page-line" | "labelled-bill" | "issue";
  readonly first?: string;
  readonly second?: string;
}

/**
 * bill-analysis's strict LabelledBill check, as test-set-quality receives it (Q7 A; change note
 * CN-51). The container binds it to bill-analysis's `parseLabelledBill`; contracts name the
 * checked value only as `unknown`, so they do not depend on bill-analysis's model.
 */
export type LabelledBillValidator = (value: unknown) => Result<unknown>;

/** C14: the labelled test set, accuracy runs and promotion; the beta sink (beta only). */
export interface TestSetQuality extends BetaHandoverSink {
  /** Errors: REAL_BILLS_NOT_ALLOWED, VALIDATION_FAILED, ROLE_DENIED, STORE_UNAVAILABLE. */
  registerTestBill(input: RegisterTestBillInput): Promise<Result<{ testBillId: TestBillId }>>;
  /** All or nothing (BR1.5). Errors: VALIDATION_FAILED, ROLE_DENIED. */
  registerSyntheticSet(input: RegisterSyntheticSetInput): Promise<Result<{ registered: number }>>;
  /** Ops with step-up (BR10.1). Errors: ALREADY_IN_FORCE, STEP_UP_REQUIRED, ROLE_DENIED. */
  recordResidencyDecision(
    input: RecordResidencyDecisionInput,
  ): Promise<Result<{ decisionId: string }>>;
  readResidencyDecision(input: TestSetStaffInput): Promise<Result<ResidencyDecisionView>>;
  listTestBills(input: ListTestBillsInput): Promise<Result<Page<TestBillSummary>>>;
  readTestBill(input: TestBillRefInput): Promise<Result<TestBillSummary>>;
  coverageReport(input: TestSetStaffInput): Promise<Result<CoverageReport>>;
  /** Errors: NOT_FOUND, REAL_BILLS_NOT_ALLOWED, VALIDATION_FAILED. */
  createUpload(
    input: CreateUploadInput,
  ): Promise<Result<{ uploadId: UploadId; expiresAt: string }>>;
  putChunk(input: PutChunkInput): Promise<Result<void>>;
  /** Errors: VALIDATION_FAILED (content check), STORE_UNAVAILABLE (quota, renderer), NOT_FOUND. */
  completeUpload(
    input: CompleteUploadInput,
  ): Promise<Result<{ pageNumber: number; sha256: string }>>;
  /** One access-log entry per page (security-design.md section 5). */
  readPage(input: ReadTestPageInput): Promise<Result<TestPageFile>>;
  /** Errors: SAME_PERSON, NOT_FOUND. */
  confirmIdentifierCheck(
    input: IdentifierCheckInput,
  ): Promise<Result<{ state: "in-set" | "deleted" }>>;
  /** Never returns the other labeller's labels (FR16.7). Errors: SAME_PERSON, LABELS_COMPLETE. */
  submitLabels(input: SubmitLabelsInput): Promise<Result<void>>;
  readLabellingData(input: TestBillRefInput): Promise<Result<LabellingData>>;
  /** Only the caller's own label until both exist (BR4.3). */
  readLabels(input: TestBillRefInput): Promise<Result<{ labels: readonly StoredLabelView[] }>>;
  /**
   * The caller's own draft, or revision 0 when none (CN-IU3). Logged as test-set access. Errors:
   * NOT_FOUND (bill not in the set), LABELS_COMPLETE, ROLE_DENIED.
   */
  readLabelDraft(input: TestBillRefInput): Promise<Result<LabelDraftView>>;
  /**
   * Saves the caller's draft over the revision last read; answers the new revision. One access-log
   * entry per staff session and bill (NFR8.3). Errors: DRAFT_STALE, DRAFT_TOO_LARGE, NOT_FOUND,
   * LABELS_COMPLETE, VALIDATION_FAILED, ROLE_DENIED.
   */
  saveLabelDraft(
    input: SaveLabelDraftInput,
  ): Promise<Result<{ revision: number; savedAt: string }>>;
  /** Deletes the caller's draft; none is not an error. Logged. Errors: NOT_FOUND, ROLE_DENIED. */
  discardLabelDraft(input: TestBillRefInput): Promise<Result<void>>;
  /** Errors: LABELS_INCOMPLETE. */
  readDifferences(
    input: TestBillRefInput,
  ): Promise<Result<{ differences: readonly LabelDifference[] }>>;
  /** Errors: LABELS_INCOMPLETE, ALREADY_RECONCILED, ROLE_DENIED, VALIDATION_FAILED. */
  reconcile(input: ReconcileInput): Promise<Result<void>>;
  /** Errors: NOT_FOUND, ROLE_DENIED, STORE_UNAVAILABLE. An already withdrawn bill answers its record. */
  withdraw(input: WithdrawInput): Promise<Result<WithdrawalAnswer>>;
  /** Every bill of the consent (BR6.6). Errors: NOT_FOUND, STEP_UP_REQUIRED, ROLE_DENIED. */
  withdrawByReferenceCode(
    input: WithdrawByReferenceCodeInput,
  ): Promise<Result<{ withdrawals: readonly WithdrawalAnswer[] }>>;
  /** Beta originals awaiting redaction, ops only (BR2.5). */
  listQuarantine(input: TestSetStaffInput): Promise<Result<{ bills: readonly QuarantinedBill[] }>>;
  /** One page picture of a beta original, ops only; one access-log entry each (BR2.5). */
  readQuarantinePage(input: ReadTestPageInput): Promise<Result<TestPageFile>>;
  /** Saves the redaction of a beta original: the original goes and the bill awaits the check (BR2.6). */
  completeRedaction(input: CompleteRedactionInput): Promise<Result<{ state: "awaiting-check" }>>;
  /**
   * Errors: SCHEMA_VERSION_UNKNOWN, UNLISTED_FIELD, VALIDATION_FAILED (BR7.1), RUN_BILLS_INVALID
   * (BR7.2), ALREADY_IMPORTED (BR7.3), SERVICE_NOT_APPROVED (BR7.4), ROLE_DENIED.
   */
  importAccuracyRun(
    input: ImportAccuracyRunInput,
  ): Promise<Result<{ accuracyRunId: AccuracyRunId }>>;
  listAccuracyRuns(
    input: TestSetStaffInput,
  ): Promise<Result<{ runs: readonly AccuracyRunSummary[] }>>;
  readAccuracyRun(input: AccuracyRunRefInput): Promise<Result<AccuracyRunDetail>>;
  /**
   * Answers the record, applied, failed or pending (BR8.7). Errors: PROMOTION_GATE_FAILED (with
   * the ordered shortfalls), LIBRARY_BUSY, STEP_UP_REQUIRED, ROLE_DENIED, NOT_FOUND.
   */
  promote(input: PromoteInput): Promise<Result<PromotionView>>;
  listPromotions(
    input: TestSetStaffInput,
  ): Promise<Result<{ promotions: readonly PromotionView[] }>>;
  /** Settles a pending record 2 minutes or more old first (BR8.12). Errors: NOT_FOUND. */
  readPromotion(input: PromotionRefInput): Promise<Result<PromotionView>>;
  dashboard(input: DashboardInput): Promise<Result<TestSetDashboard>>;
  /**
   * Ops with step-up (BR11.3). Errors: REAL_BILLS_NOT_ALLOWED, EXPORT_TOO_LARGE, ALREADY_IN_FORCE
   * (an export of this account is in progress, NFR14.5), VALIDATION_FAILED, STEP_UP_REQUIRED,
   * ROLE_DENIED.
   */
  startExport(input: StartExportInput): Promise<Result<{ exportId: ExportId }>>;
  /** The building account only, no entry (R-13). Errors: NOT_FOUND. */
  readExport(input: ExportRefInput): Promise<Result<ExportView>>;
  /** Part 1 with step-up and one entry; later parts by `checkAccess`. Errors: NOT_FOUND, STEP_UP_REQUIRED. */
  readExportPart(input: ExportPartInput): Promise<Result<ExportPartFile>>;
}
