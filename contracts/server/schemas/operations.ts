import "server-only";
import { z } from "zod";
import type { BillReaderAdapter, ScheduledJob } from "@/contracts/types/interfaces/c6";
import {
  BetaReferenceCode,
  bytes,
  calendarDate,
  fraction,
  ids,
  instant,
  MAX_BETA_REFERENCE_CODES,
  sha256Hex,
  versionLabel,
} from "@/contracts/server/schemas/primitives";
import {
  ACCESS_LOG_ACTIONS,
  ACCESS_LOG_TARGET_TYPES,
  REFERENCE_LISTS,
  STAFF_ROLES,
} from "@/contracts/server/vocabulary/vocabulary";
import {
  BillStage,
  CheckOutcome,
  DocumentType,
  RuleSnapshot,
} from "@/contracts/server/schemas/shapes";
import {
  Audience,
  LetterType,
  ReportBillDetailsInput,
  RunPurpose,
} from "@/contracts/server/schemas/reportContent";
import {
  CaseConfirmationBody,
  DeclarationBody,
  EditTargetType,
  ItemEditInput,
  LineCorrectionBody,
  MarkBody,
  RATING_REASON_CHECK,
  RatingBodyFields,
} from "@/contracts/server/schemas/requests";
import { PlanChoice, reasonFitsRating } from "@/contracts/server/vocabulary/feedback";
import {
  BILL_FEATURES,
  BILL_TYPES,
  CAPTURE_QUALITIES,
  CELL_FIELD_PATTERN,
  CELL_TEXT_MAX,
  COVERAGE_LABEL_PATTERN,
  TEST_BILL_FORMATS,
  TEST_BILL_SOURCES,
  TEST_BILL_STATES,
  qualityFitsFormat,
} from "@/contracts/server/vocabulary/testSet";

/*
 * Input schemas for every operation of C6 to C14 (contract-summary.md). Each provider
 * checks its input against these at the boundary (NFR7.1); the operation types in
 * contracts/types/interfaces are derived from them. Operations whose input is a bare
 * SessionId use `ids.SessionId`.
 */

const sessionId = ids.SessionId;
/** Upload chunk size: 4 MiB (D-CD16). */
export const CHUNK_SIZE = 4_194_304;

// ---------- C6 ----------

/** C6 `ScheduledJob` as handed to `registerScheduledJob` (CN-1: `intervalSeconds` decides). */
export const ScheduledJobInput = z.custom<ScheduledJob>(
  (value) =>
    typeof value === "object" &&
    value !== null &&
    typeof (value as ScheduledJob).name === "string" &&
    typeof (value as ScheduledJob).schedule === "string" &&
    typeof (value as ScheduledJob).intervalSeconds === "number" &&
    typeof (value as ScheduledJob).run === "function",
);

/** C6 `BetaHandoverSink.acceptBetaOriginal`. */
export const AcceptBetaOriginalInput = z.strictObject({
  file: bytes,
  documentType: z.string().min(1).max(64),
  betaConsentId: ids.BetaConsentId,
});

/** C3 `BillReaderAdapter.readPage`. */
export const ReadPageAdapterInput = z.strictObject({
  pageImage: bytes,
  pageNumber: z.int().min(1).max(1000),
  documentType: z.string().min(1).max(64),
});

// ---------- C7 session-privacy ----------

/**
 * `startSession` (CN-SP11; NFR Design change notes): the cookie value, when the browser already
 * holds one (an existing live session is kept); `replaceExisting` for "Start a new check", which
 * ends the cookie's session as discarded first; `probe`, passed only by `POST /probe/session`, which
 * marks the session and leaves it out of the start counts.
 */
export const StartSessionInput = z
  .strictObject({
    cookieValue: z.string().max(64).optional(),
    replaceExisting: z.boolean().optional(),
    probe: z.boolean().optional(),
  })
  .optional();
/**
 * Why a route resolves a session (CN-SP15; NFR Design change note): `discard` (only `DELETE
 * /session`) and `finish` (only `POST /session/finish`) answer an ENDING session too, with no
 * idle-end check.
 */
export const ResolvePurpose = z.enum(["discard", "finish"]);
/** Input schema of `resolveSession` (C7 session-privacy; CN-SP15); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const ResolveSessionInput = z.strictObject({
  cookieValue: z.string().max(64),
  purpose: ResolvePurpose.optional(),
});
/**
 * Input schema of `recordConsent` (C7 session-privacy; CN-SP4): the notice and consent-wording
 * version IDs of the texts shown are required, and the beta answer is its own operation
 * (`recordBetaConsent`, CN-SP7). Strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2).
 */
export const RecordConsentInput = z.strictObject({
  sessionId,
  noticeShown: z.boolean(),
  processingConsent: z.boolean(),
  noticeVersion: versionLabel,
  consentWordingVersion: versionLabel,
});
/** Input schema of `recordDeclaration` (C7 session-privacy; CN-SP3); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const RecordDeclarationInput = DeclarationBody.extend({ sessionId });
/**
 * Input schema of `recordBetaConsent` (C7 session-privacy; CN-SP7): agree or decline, and the
 * version ID of the beta text shown. Strict (NFR7.1, NFR7.2).
 */
export const RecordBetaConsentInput = z.strictObject({
  sessionId,
  agree: z.boolean(),
  betaTextVersion: versionLabel,
});
/** Input schema of `lockAnswers` (C7 session-privacy; CN-SP6): the bare session ID. */
export const LockAnswersInput = ids.SessionId;
/** Input schema of `recordStorageConsent` (C7 session-privacy; CN-SP8); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const RecordStorageConsentInput = z.strictObject({ sessionId, keep: z.boolean() });
/** Why a session ends: finished, idle or discarded (D-CD13). */
export const EndReason = z.enum(["finished", "idle", "discarded"]);
/** Input schema of `endSession` (C7 session-privacy); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const EndSessionInput = z.strictObject({ sessionId, reason: EndReason });

// ---------- C8 document-intake ----------

/**
 * The browser's opaque grouping value for a file: photos taken in one camera run or chosen in
 * one picker choice share it (document-intake BR4.1, CN-DI2). At most 64 URL-safe characters.
 */
export const GroupingKey = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** The upload states of a file (document-intake functional-spec.md section 6). */
export const UPLOAD_STATES = [
  "announced",
  "receiving",
  "locked",
  "splitting",
  "complete",
  "refused",
  "removed",
  "released",
] as const;
/** One upload state. */
export const UploadState = z.enum(UPLOAD_STATES);

/** The codes a refused file can carry (document-intake entities.md, `refusalCode`). */
export const REFUSAL_CODES = [
  "UNSUPPORTED_FORMAT",
  "LIMIT_PAGES",
  "PASSWORD_ATTEMPTS_USED",
  "FILE_DAMAGED",
  "REPLACEMENT_NOT_ONE_PAGE",
  "TIMED_OUT",
] as const;
/** One refusal code. */
export const RefusalCode = z.enum(REFUSAL_CODES);

/** How a file's current type was set (document-intake BR6.2 to BR6.4). */
export const TypeSource = z.enum(["none", "pdf-words", "file-name", "printed-title", "family"]);

/**
 * One file of a session as `listFiles` answers it, without any name (document-intake BR3.9,
 * CN-DI2). `documentId` and `position` are set once the file has joined a document.
 */
export const ListedFile = z.strictObject({
  fileId: ids.FileId,
  documentId: ids.DocumentId.optional(),
  position: z.int().min(1).optional(),
  uploadState: UploadState,
  refusalCode: RefusalCode.optional(),
  receivedBytes: z.int().min(0),
  sizeBytes: z.int().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  documentType: DocumentType,
  typeSource: TypeSource,
  pageCount: z.int().min(0).optional(),
  passwordProtected: z.boolean(),
  attemptsLeft: z.int().min(0).max(5).optional(),
});

/** The answer of `listFiles`: every file not removed, in announce order (BR3.9). */
export const FileListing = z.strictObject({ files: z.array(ListedFile) });

/** Input schema of `announceFile` (C8 document-intake); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const AnnounceFileInput = z.strictObject({
  sessionId,
  fileName: z.string().min(1).max(255),
  sizeBytes: z.int().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  mediaType: z.string().min(3).max(100),
  groupingKey: GroupingKey,
  replacesPageId: ids.PageId.optional(),
});
/** Input schema of `fileRef` (C8 document-intake); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const FileRefInput = z.strictObject({ sessionId, fileId: ids.FileId });
/** Input schema of `appendChunk` (C8 document-intake); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const AppendChunkInput = z.strictObject({
  sessionId,
  fileId: ids.FileId,
  offset: z.int().min(0),
  bytes: bytes.refine((b) => b.byteLength >= 1 && b.byteLength <= CHUNK_SIZE, {
    message: "chunk size out of range",
  }),
});
/**
 * The most first bytes of a chunk `checkChunk` takes: document-intake's format probe window
 * (`FORMAT_PROBE_BYTES`, the 1,024-byte PDF header window), so the check sees what `appendChunk`'s
 * format check sees.
 */
export const CHECK_CHUNK_FIRST_BYTES = 1024;
/**
 * Input schema of `checkChunk` (C8 document-intake; session-privacy security-design section 6,
 * NFR Requirements R-12): the chunk's offset, its first bytes and its length, but never the chunk.
 * It answers as `appendChunk` would, storing no bytes. Strict (NFR7.1, NFR7.2).
 */
export const CheckChunkInput = z.strictObject({
  sessionId,
  fileId: ids.FileId,
  offset: z.int().min(0),
  firstBytes: bytes.refine((b) => b.byteLength >= 1 && b.byteLength <= CHECK_CHUNK_FIRST_BYTES, {
    message: "first bytes out of range",
  }),
  size: z.int().min(1).max(CHUNK_SIZE),
});
/** The most UTF-8 bytes a PDF password may have (document-intake NFR7.5, NFR7.8). */
export const MAX_PASSWORD_BYTES = 1024;
/**
 * A PDF password of 1 to 1,024 UTF-8 bytes (document-intake NFR7.5). The C1 route passes it as
 * bytes taken from the raw request, so it never becomes a JavaScript string that could not be
 * overwritten (document-intake security-design section 10); an in-process caller may pass a
 * string. Either way it goes only to the renderer's standard input (BR5.1).
 */
export const PdfPassword = z.union([
  z
    .string()
    .min(1)
    .refine((s) => Buffer.byteLength(s, "utf8") <= MAX_PASSWORD_BYTES, {
      message: "password too long",
    }),
  bytes.refine((b) => b.byteLength >= 1 && b.byteLength <= MAX_PASSWORD_BYTES, {
    message: "password length out of range",
  }),
]);
/** Input schema of `unlockPdf` (C8 document-intake); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const UnlockPdfInput = z.strictObject({
  sessionId,
  fileId: ids.FileId,
  password: PdfPassword,
});
/**
 * Where a family's type choice applies (document-intake BR6.4, CN-DI2): `document` sets every
 * photo of the file's document (the default for a photo), `file` sets this file only (the only
 * value for a PDF).
 */
export const DocumentScope = z.enum(["document", "file"]);
/**
 * Input schema of `setDocumentType` (C8 document-intake); strict, an unknown field is
 * VALIDATION_FAILED (NFR7.1, NFR7.2). The type must be on the fixed list (BR6.1); `scope` is
 * optional and defaults by the file's kind (BR6.4, CN-DI2).
 */
export const SetDocumentTypeInput = z.strictObject({
  sessionId,
  fileId: ids.FileId,
  documentType: DocumentType,
  scope: DocumentScope.optional(),
});
/** Input schema of `setBillStage` (C8 document-intake); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const SetBillStageInput = z.strictObject({ sessionId, billStage: BillStage });
/** Input schema of `pageRef` (C8 document-intake); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const PageRefInput = z.strictObject({ sessionId, pageId: ids.PageId });
/**
 * Where a page came from (change note CN-CP3; case-processing BR3.2, BR6.2): `pdf` for a page of a
 * PDF, `image` for a photo. Decides the read budget and the first-look expectation.
 */
export const PAGE_SOURCES = ["pdf", "image"] as const;
/** A page's source (CN-CP3). */
export const PageSource = z.enum(PAGE_SOURCES);
/**
 * The most pages `pagesToProcess` answers: a session's pages stand in at most 60 places
 * (document-intake BR2.3), because a re-upload takes the place of the page it replaces (BR7.4).
 */
export const MAX_PAGES_TO_PROCESS = 60;
/**
 * One page of `pagesToProcess` (C8, W8 step 1): `documentId` added by CN-DI2, `source` by CN-CP3.
 * Strict, so a provider answering an unknown field is caught by the shape tests.
 */
export const PageToProcess = z.strictObject({
  fileId: ids.FileId,
  pageId: ids.PageId,
  pageNumber: z.int().min(1).max(1000),
  documentId: ids.DocumentId,
  documentType: DocumentType,
  source: PageSource,
});
/** The answer of `pagesToProcess` (C8): the pages ready to read, in document order. */
export const PagesToProcessAnswer = z.array(PageToProcess).max(MAX_PAGES_TO_PROCESS);
/**
 * One file as `billModelInputs` lists it for `buildBillModel` (document-intake BR11.1, CN-DI1,
 * CN-DI2): its document, its current type and whether it was removed after reading.
 */
export const BillModelDocument = z.strictObject({
  fileId: ids.FileId,
  documentId: ids.DocumentId,
  documentType: DocumentType,
  removed: z.boolean(),
});
/** The most files `billModelInputs` lists: 20 counted files plus their one-page re-uploads. */
export const MAX_BILL_MODEL_DOCUMENTS = 200;
/**
 * The answer of `billModelInputs` (C8, BR11.1): the session's bill stage, when answered, and every
 * file that has pages read or was removed after reading.
 */
export const BillModelInputs = z.strictObject({
  billStage: BillStage.optional(),
  documents: z.array(BillModelDocument).max(MAX_BILL_MODEL_DOCUMENTS),
});
/** A page left out as a copy of another, and the page kept (bill-analysis BR1.6, CN-DI1). */
export const DuplicatePagePair = z.strictObject({
  copyPageId: ids.PageId,
  keptPageId: ids.PageId,
});
/** The most pages a session can hold, and so the most duplicate pairs (BR2.3, BR2.4). */
export const MAX_DUPLICATE_PAIRS = 200;
/**
 * Input schema of `recordBillModelResults` (C8 document-intake, CN-DI2); strict, an unknown field
 * is VALIDATION_FAILED. The lists replace the ones recorded before (W11 step 2; BR7.6, BR10.3).
 */
export const RecordBillModelResultsInput = z.strictObject({
  sessionId,
  duplicatePages: z.array(DuplicatePagePair).max(MAX_DUPLICATE_PAIRS),
  summaryBillFileIds: z.array(ids.FileId).max(MAX_BILL_MODEL_DOCUMENTS),
});
/** The reading states case-processing records after the read step (document-intake BR7.1). */
export const RECORDED_READ_STATES = ["read", "unreadable", "failed"] as const;
/**
 * Input schema of `recordReadResults` (C8 document-intake, CN-DI2; replaces `recordPageQuality`);
 * strict, an unknown field is VALIDATION_FAILED. One page's result after the read step
 * (document-intake W9, BR7.1): its reading state and, for a read or unreadable page, its
 * legibility, the printed "Page n of m", whether hospital content was found and, for page 1 of a
 * file, the printed title. A failed page carries nothing else. The title is used once for the
 * type and dropped (BR1.2, BR6.3).
 */
export const RecordReadResultsInput = z
  .strictObject({
    sessionId,
    pageId: ids.PageId,
    readState: z.enum(RECORDED_READ_STATES),
    legibility: fraction.optional(),
    pageOfPage: z
      .strictObject({
        current: z.int().min(1).max(1000).optional(),
        total: z.int().min(1).max(1000).optional(),
      })
      .optional(),
    contentFound: z.boolean().optional(),
    printedTitle: z.string().min(1).max(80).optional(),
  })
  .refine(
    (r) =>
      r.readState !== "failed" ||
      (r.legibility === undefined &&
        r.pageOfPage === undefined &&
        r.contentFound === undefined &&
        r.printedTitle === undefined),
    { message: "a failed page carries no reading" },
  );
/**
 * Input schema of `skipReupload` (C8 document-intake, CN-DI2); strict, an unknown field is
 * VALIDATION_FAILED. The family goes on without a better copy of the page (BR7.7).
 */
export const SkipReuploadInput = z.strictObject({ sessionId, pageId: ids.PageId });
export { BetaReferenceCode, MAX_BETA_REFERENCE_CODES };
/**
 * What `betaReferenceCodes` answers (C8 document-intake, CN-DI2; W14): the session's codes not yet
 * confirmed as shown, oldest file first. Empty outside the closed beta.
 */
export const BetaReferenceCodes = z.strictObject({
  referenceCodes: z.array(BetaReferenceCode).max(MAX_BETA_REFERENCE_CODES),
});
/**
 * Input schema of `confirmBetaReferenceCodesShown` (C8 document-intake, CN-DI2; W14, BR8.5): the
 * codes family-ui showed. Only these are cleared, so a code that arrived after the read is kept
 * for the next one; a code already cleared, or never held, is ignored (answers by state, NFR3.3).
 */
export const ConfirmBetaReferenceCodesShownInput = z.strictObject({
  sessionId,
  referenceCodes: z.array(BetaReferenceCode).min(1).max(MAX_BETA_REFERENCE_CODES),
});
/**
 * Input schema of `markProbeSession` (C8 document-intake, CN-DI2; infrastructure-design review
 * R-06): the session the external probe started through the probe route. Its calls are labelled
 * `probe` and left out of the good-call ratio; it ends, like any session, with `deleteSessionData`.
 */
export const MarkProbeSessionInput = ids.SessionId;

// ---------- C9 case-processing ----------

/**
 * The answer of `preparationStatus` (C9 case-processing; session-privacy CN-SP10): `preparing` as
 * `isPreparing` (a job queued, running or held); `preparationEndedAt` when the session last stopped
 * having such a job, absent when no job ever ran. A read: it writes nothing.
 */
export const PreparationStatus = z.strictObject({
  preparing: z.boolean(),
  preparationEndedAt: instant.optional(),
});

/** Input schema of `startJob` (C9 case-processing); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const StartJobInput = z.strictObject({
  sessionId,
  /** `bill-model` rebuilds the bill model and runs the checks without reading (BR11.2, CN-DI1). */
  from: z.enum(["read", "bill-model", "checks"]),
  onlyFileId: ids.FileId.optional(),
});

// ---------- C10 bill-analysis ----------

/**
 * Input schema of `readPage` (C10 bill-analysis); strict, an unknown field is VALIDATION_FAILED
 * (NFR7.1, NFR7.2). `fileId` and `pageNumber` are required since change note CN-7: case-processing
 * takes both from document-intake's `pagesToProcess`.
 */
export const ReadPageInput = z.strictObject({
  sessionId,
  fileId: ids.FileId,
  pageId: ids.PageId,
  pageNumber: z.int().min(1).max(1000),
  pageImage: bytes,
  documentType: z.string().min(1).max(64),
  adapter: z.custom<BillReaderAdapter>(
    (value) =>
      typeof value === "object" &&
      value !== null &&
      typeof (value as BillReaderAdapter).readPage === "function",
  ),
});
/**
 * `billStage` is optional: the skeleton never asks "When are you checking?". `documents` is
 * document-intake's `billModelInputs` list (CN-DI1): when given, each listed type is used in place
 * of the one recorded at reading, removed files are left out and the pages of one document join
 * one bill document.
 */
export const BuildBillModelInput = z.strictObject({
  sessionId,
  snapshot: RuleSnapshot,
  billStage: BillStage.optional(),
  documents: z.array(BillModelDocument).max(MAX_BILL_MODEL_DOCUMENTS).optional(),
});
/** Input schema of `applyCaseConfirmation` (C10 bill-analysis); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const ApplyCaseConfirmationInput = z.strictObject({
  sessionId,
  fields: CaseConfirmationBody,
});
/** Input schema of `applyLineCorrection` (C10 bill-analysis); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const ApplyLineCorrectionInput = LineCorrectionBody.extend({
  sessionId,
  lineId: ids.LineId,
});
/** Input schema of `runChecks` (C10 bill-analysis); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const RunChecksInput = z.strictObject({ sessionId, snapshot: RuleSnapshot });
/**
 * The answer of `runChecks` (C10): the run, its purpose and its outcomes. `purpose` is added by
 * change note CN-CP1: the value bill-analysis already decides and stores (its BR6.6), so
 * case-processing passes it to `buildFindings` and never decides it itself (case-processing BR3.5).
 */
export const RunChecksAnswer = z.strictObject({
  checkRunId: ids.CheckRunId,
  purpose: RunPurpose,
  outcomes: z.array(CheckOutcome),
});
/** `labelledBill` is owned by bill-analysis' Functional Design (accuracy-runner only). */
export const RunChecksOnLabelledInput = z.strictObject({
  labelledBill: z.record(z.string(), z.unknown()),
  snapshot: RuleSnapshot,
});

// ---------- C10 bill-analysis: the accuracy operations (CN-17) ----------

/** The reader tiers an accuracy run may read on; never the real-bill tier (NFR9.1; CN-17). */
export const ACCURACY_READER_TIERS = ["code-tests", "reader-test", "production-synthetic"] as const;

/** `checkLabelledBill`: the same input as `runChecksOnLabelled`, with no store or reader (CN-17). */
export const CheckLabelledBillInput = RunChecksOnLabelledInput;

/** `readAccuracyPage`: one synthetic page for the caller-supplied reader (CN-17). */
export const ReadAccuracyPageInput = z.strictObject({
  pageImage: bytes,
  pageNumber: z.int().min(1).max(1000),
  documentType: z.string().min(1).max(64),
});

/** `isReaderApprovedForRealBills`: a reader name and exact version (CN-17; NFR19.1). */
export const ReaderApprovalInput = z.strictObject({
  readerName: versionLabel,
  readerVersion: versionLabel,
});

/** One read cell: a field name and its text as printed (CN-17). */
const AccuracyCell = z.strictObject({
  field: z.string().min(1).max(64),
  text: z.string().max(2000),
});

/**
 * The answer of `readAccuracyPage` (CN-17): the page's state, the reader's name and version, and
 * the header values, totals and line cells as read. The six restricted header values are never
 * returned, and lines holding Indian script are counted as unread, as `readPage` stores them.
 */
export const AccuracyPageReading = z.strictObject({
  state: z.enum(["read", "unreadable"]),
  readerName: versionLabel,
  readerVersion: versionLabel,
  legibility: fraction,
  headerFields: z.array(AccuracyCell).max(200),
  totals: z.array(AccuracyCell).max(200),
  lines: z.array(z.strictObject({ cells: z.array(AccuracyCell).max(64) })).max(2000),
  unreadLineCount: z.int().min(0).max(4000),
});

/**
 * The classes `checkClasses` gives (CN-17, Q8 B): a check's own class from bill-analysis's check
 * definitions when it is "Likely error" or "Worth asking"; `no-class` when the definition gives
 * neither (an "Explained" guidance check, or one whose class is decided per result), never a guess.
 */
export const ACCURACY_CHECK_CLASSES = ["likely-error", "worth-asking", "no-class"] as const;

/** The answer of `checkClasses` (CN-17, Q8 B): one entry per check bill-analysis builds. */
export const AccuracyCheckClasses = z
  .array(
    z.strictObject({
      checkId: ids.CheckId,
      checkClass: z.enum(ACCURACY_CHECK_CLASSES),
    }),
  )
  .max(200);

// ---------- C11 findings-report ----------

// Reshaped by change note CN-19 (findings-report functional-spec section 15, R-10).

/** The check run a build is for (CN-19): its ID, purpose and rule library version (BR1.4). */
export const BuildRun = z.strictObject({
  checkRunId: ids.CheckRunId,
  purpose: RunPurpose,
  ruleLibraryVersion: versionLabel,
});
/** Input schema of `buildFindings` (C11 findings-report); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const BuildFindingsInput = z.strictObject({
  sessionId,
  run: BuildRun,
  outcomes: z.array(CheckOutcome).max(200),
  snapshot: RuleSnapshot,
  billDetails: ReportBillDetailsInput,
});
/** A report revision number: a positive whole number (R-10). */
export const RevisionNumber = z.int().min(1);
/** Output schema of `buildFindings` (R-10): the finding IDs and the revision it opened. */
export const BuildFindingsOutput = z.strictObject({
  findingIds: z.array(ids.FindingId),
  revision: RevisionNumber,
});
/**
 * Input schema of `buildReport` (C11 findings-report; R-10): it names the revision `buildFindings`
 * returned and that revision's check run; strict, an unknown field is VALIDATION_FAILED.
 */
export const BuildReportInput = z.strictObject({
  sessionId,
  checkRunId: ids.CheckRunId,
  revision: RevisionNumber,
  snapshot: RuleSnapshot,
});
/** Input schema of `reportContent` (C11 findings-report, CN-19); strict. */
export const ReportContentInput = z.strictObject({
  sessionId,
  audience: Audience,
  includeDisputePack: z.boolean(),
});
/** Input schema of `setMark` (C11 findings-report); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const SetMarkInput = MarkBody.extend({ sessionId, findingId: ids.FindingId });
/** Letter kinds: the five of findings-report's Functional Design (CN-19). */
export { LetterType };
/** Input schema of `generateLetter` (C11 findings-report); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const GenerateLetterInput = z.strictObject({
  sessionId,
  letterType: LetterType,
  audience: Audience.optional(),
});

/** Input schema of `checkWording` (C11 findings-report); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const CheckWordingInput = z.strictObject({ text: z.string().max(20_000) });

// ---------- C12 feedback-insights ----------

/**
 * Input schema of `rateFinding` (C12 feedback-insights); strict, an unknown field is VALIDATION_FAILED
 * (NFR7.1, NFR7.2). The rating and reason are the CN-27 enums, and a reason must belong to the
 * rating (BR1.3).
 */
export const RateFindingInput = RatingBodyFields.extend({
  sessionId,
  findingId: ids.FindingId,
}).refine(reasonFitsRating, RATING_REASON_CHECK);
/** Input schema of `clearRating` (C12 feedback-insights, change note CN-26); strict (NFR7.1, NFR7.2). */
export const ClearRatingInput = z.strictObject({ sessionId, findingId: ids.FindingId });
/** Input schema of `recordPlan` (C12 feedback-insights); one of the five PlanChoice codes (CN-27). */
export const RecordPlanInput = z.strictObject({ sessionId, answer: PlanChoice });

// ---------- C13 rules-access ----------
// Reshaped by change note CN-13 (rules-access U9): change sets, self-approval, step-up and the
// staff-account and access-log operations. Strict; an unknown field is VALIDATION_FAILED.

/** Input schema of `snapshotAt` (C13 rules-access); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const SnapshotAtInput = z.strictObject({ ruleLibraryVersion: versionLabel });
/** Input schema of `grievanceTimelines` (C13): the same as `snapshotAt` (NFR7.1). */
export const GrievanceTimelinesInput = SnapshotAtInput;
/** The staff roles (FR15.2). */
export const StaffRole = z.enum(STAFF_ROLES);

// `EditTargetType` and `ItemEditInput` live in requests.ts (the C2 change routes use them too).
export { EditTargetType, ItemEditInput };
/** How a change came about (rules-access entities.md RuleChange.kind). */
export const ChangeKind = z.enum([
  "edit",
  "state-switch",
  "promotion",
  "import",
  "declaration-sync",
]);
/** Input schema of `proposeChange` (C13): a change set of 1 to 50,000 edits (CN-13; BR2.1). */
export const ProposeChangeInput = z.strictObject({
  staffId: ids.StaffId,
  edits: z.array(ItemEditInput).min(1).max(50_000),
  why: z.string().min(1).max(1000),
  source: z.string().min(1).max(500),
  kind: ChangeKind.optional(),
});
/** Input schema of `approveChange` (C13); the self-approval reason is required when the approver proposed it (BR3.3). */
export const ApproveChangeInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId.optional(),
  changeId: ids.ChangeId,
  selfApprovalReason: z.string().min(1).max(300).optional(),
});
/** Input schema of `withdrawChange` (C13; BR2.6). */
export const WithdrawChangeInput = z.strictObject({
  staffId: ids.StaffId,
  changeId: ids.ChangeId,
});
/**
 * Input schema of `setCheckLive` (C13): called only by test-set-quality's promotion (BR4.7). The
 * caller names the library version it read with `promotionBasis`; rules-access compares it with the
 * version in force inside the library lock and refuses `LIBRARY_CHANGED` when they differ (CN-TQ6;
 * change note CN-45).
 */
export const SetCheckLiveInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId.optional(),
  checkId: ids.CheckId,
  promotionRecordId: ids.PromotionId,
  expectedVersionInForce: versionLabel,
});
/**
 * Input schema of `promotionBasis` (C13 additive; change note CN-44; test-set-quality BR8.11): the
 * check and the library version label a run measured. A system read for the promotion and the
 * settle step; it names no staff member and writes no access-log entry.
 */
export const PromotionBasisInput = z.strictObject({
  checkId: ids.CheckId,
  sinceVersion: versionLabel,
});
/** A check's state as `promotionBasis` answers it: a stored check's state, or `retired`. */
export const PromotionBasisCheckState = z.enum(["live", "shadow", "off", "retired"]);
/** What `promotionBasis` answers (C13 additive, CN-44; BR8.11, RF1 A), read from the store. */
export const PromotionBasis = z.strictObject({
  versionInForce: versionLabel,
  lastNonPromotionVersion: versionLabel,
  changedSinceRun: z.boolean(),
  checkState: PromotionBasisCheckState,
  promotionRecordId: ids.PromotionId.optional(),
});
/** Input schema of `switchCheckState` (C13; CN-16): "switch now", ops with step-up, to shadow or off with a typed reason (BR4.5, BR4.6). */
export const SwitchCheckStateInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId.optional(),
  checkId: ids.CheckId,
  state: z.enum(["shadow", "off"]),
  reason: z.string().min(1).max(300),
});
/** Input schema of `syncDeclarations` (C13; CN-16): the declaration sync, ops with step-up (BR4.2, BR4.3). */
export const SyncDeclarationsInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId.optional(),
});
/** The provider's verified identity (C4; BR9.1): the issuer and subject, and whether it met the strong sign-in definition. */
export const SignInInput = z.strictObject({
  verifiedIdentity: z.strictObject({
    issuer: z.string().min(1).max(256),
    subject: z.string().min(1).max(256),
    strongSignIn: z.boolean(),
  }),
});
/**
 * Input schema of `resolveStaffSession` (C13 additive, change note CN-IU1): the `hbc_staff` cookie
 * value, absent when the browser sent none. Used only by internal-ui's page guard (W1).
 */
export const ResolveStaffSessionInput = z.strictObject({
  staffCookie: z.string().min(1).max(1024).optional(),
});
/** Input schema of `signOut` (C13; BR9.2). */
export const SignOutInput = z.strictObject({ staffSessionId: ids.StaffSessionId });
/** Input schema of `requireRole` (C13 rules-access); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const RequireRoleInput = z.strictObject({ staffId: ids.StaffId, role: StaffRole });
/** Whether an access was allowed or denied (rules-access entities.md AccessLogEntry.outcome). */
export const AccessOutcome = z.enum(["allowed", "denied"]);
/** Input schema of `logAccess` (C13): the fixed lists of action and target type, an ID target, no free text (BR11.5). */
export const LogAccessInput = z.strictObject({
  staffId: ids.StaffId,
  action: z.enum(ACCESS_LOG_ACTIONS),
  targetType: z.enum(ACCESS_LOG_TARGET_TYPES),
  targetId: z.string().min(1).max(80).optional(),
  outcome: AccessOutcome,
});
/** The longest step-up window a caller may ask for: the 10 minutes of rules-access's step-up (BR9.4). */
export const MAX_STEP_UP_SECONDS = 600;
/** A step-up window in whole seconds, 1 to 600 (CN-TQ5; change note CN-43). */
const stepUpSeconds = z.int().min(1).max(MAX_STEP_UP_SECONDS);
/**
 * Input schema of `authorize` (C13): the role check and the access-log entry in one call (CN-13;
 * BR11.1). With `stepUp` the staff session must also hold a second factor within that many
 * seconds; a lapsed one is refused `STEP_UP_REQUIRED` and writes no entry (CN-TQ5; CN-43).
 */
export const AuthorizeInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId.optional(),
  roles: z.array(StaffRole).min(1).max(3),
  action: z.enum(ACCESS_LOG_ACTIONS),
  targetType: z.enum(ACCESS_LOG_TARGET_TYPES),
  targetId: z.string().min(1).max(80).optional(),
  stepUp: z.strictObject({ withinSeconds: stepUpSeconds }).optional(),
});
/**
 * Input schema of `checkAccess` (C13 additive, CN-TQ5; change note CN-43): the same role and
 * step-up checks as `authorize`, answering allow or deny and writing no access-log entry. Used only
 * by test-set-quality's export module (export parts 2 onwards and the export state read).
 */
export const CheckAccessInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId,
  roles: z.array(StaffRole).min(1).max(3),
  action: z.enum(ACCESS_LOG_ACTIONS),
  targetType: z.enum(ACCESS_LOG_TARGET_TYPES),
  targetId: z.string().min(1).max(80).optional(),
  stepUpWithinSeconds: stepUpSeconds.optional(),
});
/** Input of the C13 operations that export the snapshot file (ops only, step-up; BR5.9). */
export const ExportSnapshotFileInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId.optional(),
});
/** A page of a C13 list operation: at most 200 rows, by keyset (performance design 4). */
export const ListInput = z.strictObject({
  staffId: ids.StaffId,
  after: z.string().min(1).max(200).optional(),
  limit: z.int().min(1).max(200).optional(),
});
/**
 * Input of `listItems` (C13; change note CN-IU8): the list input, plus an optional reference list
 * to show; an unknown list is `VALIDATION_FAILED`.
 */
export const ListItemsInput = ListInput.extend({ list: z.enum(REFERENCE_LISTS).optional() });
/**
 * Input of `readChange` (C13 additive, change note CN-IU4): one change and a page of at most 200 of
 * its edits; `after` is the position of the last edit of the previous page.
 */
export const ReadChangeInput = z.strictObject({
  staffId: ids.StaffId,
  changeId: ids.ChangeId,
  after: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,4})$/)
    .optional(),
  limit: z.int().min(1).max(200).optional(),
});
/** Input of `readLabellingSettings` (C13 additive, change note CN-IU5). */
export const ReadLabellingSettingsInput = z.strictObject({ staffId: ids.StaffId });
/** Input of the account operations that name an account (BR9.4). */
export const AccountRefInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId.optional(),
  accountId: ids.StaffId,
});
/** Input schema of `addAccount` (C13; BR9.4, BR9.5). */
export const AddAccountInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId.optional(),
  displayName: z.string().min(1).max(100),
  issuer: z.string().min(1).max(256),
  subject: z.string().min(1).max(256),
  roles: z.array(StaffRole).min(1).max(3),
});
/** Input schema of `setRoles` (C13; BR9.4). */
export const SetRolesInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId.optional(),
  accountId: ids.StaffId,
  roles: z.array(StaffRole).min(1).max(3),
});

// ---------- C14 test-set-quality ----------

/*
 * Change note CN-39 (test-set-quality functional-spec.md section 10; code-generation Step 3): the C14
 * inputs are typed with the shapes of test-set-quality entities.md instead of `z.unknown()`, and the
 * Bolt 24 operations are added. Every schema is strict; the unit reads route bodies with its own
 * strict reader, so an unlisted field is `UNLISTED_FIELD` and an unknown version
 * `SCHEMA_VERSION_UNKNOWN` (NFR7.5).
 */

const coverageLabel = z.string().max(64).regex(COVERAGE_LABEL_PATTERN);

/** The seven coverage attributes of a test bill (test-set-quality BR1.4). */
export const TestBillCoverage = z
  .strictObject({
    indianState: coverageLabel,
    hospitalType: coverageLabel,
    procedureType: coverageLabel,
    billType: z.enum(BILL_TYPES),
    documentFormat: z.enum(TEST_BILL_FORMATS),
    captureQuality: z.enum(CAPTURE_QUALITIES),
    hasDischargeSummary: z.boolean(),
  })
  .superRefine((coverage, ctx) => {
    if (!qualityFitsFormat(coverage.documentFormat, coverage.captureQuality)) {
      ctx.addIssue({ code: "custom", path: ["captureQuality"], message: "quality and format" });
    }
  });

/** The reference code written on a signed consent form: 6 to 16 letters and digits (BR3.2). */
export const ReferenceCode = z.string().regex(/^[A-Za-z0-9]{6,16}$/);

/** A new written consent (BR3.1): kind, date, collector and reference code; no contact details. */
export const NewConsentInput = z.strictObject({
  consentKind: z.literal("personal-network-written"),
  givenOn: calendarDate,
  referenceCode: ReferenceCode,
  collectedBy: ids.StaffId,
});

/** The consent of a consented bill: an existing consent that is not withdrawn, or a new one. */
export const ConsentChoice = z.union([
  z.strictObject({ existing: ids.ContributorConsentId }),
  z.strictObject({ new: NewConsentInput }),
]);

/** A synthetic bill's answer-key fingerprint (BR1.5, BR1.6): never the key's content. */
export const AnswerKeyInput = z.strictObject({
  fingerprint: sha256Hex,
  generatorVersion: versionLabel,
});

/**
 * Input schema of `registerTestBill` (C14; BR1.1 to BR1.6): a consented bill with its consent, or
 * one synthetic bill with its generator ID and answer-key fingerprint. `beta` stays in the list of
 * sources, but a beta bill arrives only through the BetaHandoverSink and is refused here.
 */
export const RegisterTestBillInput = z.discriminatedUnion("source", [
  z.strictObject({
    staffId: ids.StaffId,
    source: z.literal("consented"),
    consent: ConsentChoice,
    coverage: TestBillCoverage,
  }),
  z.strictObject({
    staffId: ids.StaffId,
    source: z.literal("synthetic"),
    testBillId: ids.TestBillId,
    coverage: TestBillCoverage,
    answerKey: AnswerKeyInput,
  }),
  z.strictObject({
    staffId: ids.StaffId,
    source: z.literal("beta"),
    consent: ConsentChoice,
    coverage: TestBillCoverage,
  }),
]);

/** One bill of a synthetic set (W2; BR1.5): its generator ID, coverage and answer-key fingerprint. */
export const SyntheticSetBill = z.strictObject({
  testBillId: ids.TestBillId,
  coverage: TestBillCoverage,
  answerKey: AnswerKeyInput,
});

/** Input schema of `registerSyntheticSet` (C14 additive; W2, BR1.5): all or nothing. */
export const RegisterSyntheticSetInput = z.strictObject({
  staffId: ids.StaffId,
  manifest: z.strictObject({
    schemaVersion: z.literal(1),
    notice: z.string().min(1).max(200),
    testBillIds: z.array(ids.TestBillId).min(1).max(2000),
  }),
  bills: z.array(SyntheticSetBill).min(1).max(2000),
});

/** Input schema of `recordResidencyDecision` (C14 additive; BR10.1): ops with step-up. */
export const RecordResidencyDecisionInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId.optional(),
  decidedOn: calendarDate,
  summary: z.string().min(1).max(500),
  whereRecorded: z.string().min(1).max(500),
});

/** The most pages a test bill may have (security-design.md section 4). */
export const MAX_TEST_BILL_PAGES = 60;
/** The largest redacted page or original (security-design.md section 4). */
export const MAX_TEST_PAGE_BYTES = 25_000_000;

/** Input schema of `createUpload` (C14 additive; CN-TQ1): one redacted page, in 4 MiB chunks. */
export const CreateUploadInput = z
  .strictObject({
    staffId: ids.StaffId,
    testBillId: ids.TestBillId,
    pageNumber: z.int().min(1).max(MAX_TEST_BILL_PAGES),
    format: z.enum(["pdf", "png"]),
    totalBytes: z.int().min(1).max(MAX_TEST_PAGE_BYTES),
    chunkCount: z
      .int()
      .min(1)
      .max(Math.ceil(MAX_TEST_PAGE_BYTES / CHUNK_SIZE)),
  })
  .superRefine((upload, ctx) => {
    if (upload.chunkCount !== Math.ceil(upload.totalBytes / CHUNK_SIZE)) {
      ctx.addIssue({ code: "custom", path: ["chunkCount"], message: "chunks of 4 MiB" });
    }
  });

/** Input schema of `putChunk` (C14 additive; CN-TQ1): chunk `n` of an upload, counted from 1. */
export const PutChunkInput = z.strictObject({
  staffId: ids.StaffId,
  testBillId: ids.TestBillId,
  uploadId: ids.UploadId,
  n: z
    .int()
    .min(1)
    .max(Math.ceil(MAX_TEST_PAGE_BYTES / CHUNK_SIZE)),
  bytes,
});

/** Input schema of `completeUpload` (C14 additive; CN-TQ1). */
export const CompleteUploadInput = z.strictObject({
  staffId: ids.StaffId,
  testBillId: ids.TestBillId,
  uploadId: ids.UploadId,
});

/** Input schema of `confirmIdentifierCheck` (C14 additive; BR2.3): by someone other than the redactor. */
export const IdentifierCheckInput = z.strictObject({
  staffId: ids.StaffId,
  testBillId: ids.TestBillId,
  outcome: z.enum(["no-identifier", "identifier-found"]),
});

/** A line's position on the bill: its page and its line on that page, both from 1 (BR4.7). */
export const LinePosition = z.strictObject({
  page: z.int().min(1).max(1000),
  line: z.int().min(1).max(2000),
});

/** One cell of a page line as written: the runner's Cell form. */
export const PageLineCell = z.strictObject({
  field: z.string().regex(CELL_FIELD_PATTERN),
  text: z.string().max(CELL_TEXT_MAX),
});

/** One page of a label's page lines (entities.md PageLines), without IDs: the unit sets them. */
export const PageLinesInput = z.strictObject({
  pageNumber: z.int().min(1).max(1000),
  lines: z
    .array(
      z.strictObject({
        cells: z.array(PageLineCell).max(64),
        features: z.array(z.enum(BILL_FEATURES)).max(16),
      }),
    )
    .max(2000),
});

/** One issue label by line position (entities.md IssueLabel, as submitted). */
export const IssueLabelInput = z.strictObject({
  checkId: ids.CheckId,
  lines: z.array(LinePosition).max(20_000),
});

/**
 * The label envelope (FD review-02 R-12): the LabelledBill without its `lineId` fields, each bill
 * line carrying its position as `at: { page, line }`; the page lines; and the issue labels by
 * position. The unit fills every `lineId` from the position, then runs bill-analysis's strict
 * LabelledBill check through the injected validator (CN-51).
 */
export const LabelEnvelope = z.strictObject({
  schemaVersion: z.literal(1),
  labelledBill: z.record(z.string(), z.unknown()),
  pageLines: z.array(PageLinesInput).min(1).max(1000),
  issueLabels: z.array(IssueLabelInput).max(64),
});

/** Input schema of `submitLabels` (C14 test-set-quality; BR4): the label envelope of R-12. */
export const SubmitLabelsInput = z.strictObject({
  staffId: ids.StaffId,
  testBillId: ids.TestBillId,
  labels: LabelEnvelope,
});

/** How one difference between the two labels is settled (entities.md Settlement; BR5.2). */
export const SettlementInput = z.strictObject({
  differenceKey: z.string().min(1).max(500),
  resolution: z.enum(["first-label", "second-label", "new-value"]),
  value: z.string().min(1).max(20_000).optional(),
  reason: z.string().min(1).max(2000),
  publicSourceRef: z.string().min(1).max(500).optional(),
});

/** Input schema of `reconcile` (C14 test-set-quality; BR5.2, BR5.3): one settlement per difference. */
export const ReconcileInput = z.strictObject({
  staffId: ids.StaffId,
  testBillId: ids.TestBillId,
  resolution: z.strictObject({ settlements: z.array(SettlementInput).max(50_000) }),
  reason: z.string().min(1).max(2000),
});

/** Input of the C14 reads that name one bill (detail, labelling data, labels, differences). */
export const TestBillRefInput = z.strictObject({
  staffId: ids.StaffId,
  testBillId: ids.TestBillId,
});

/** The largest label draft: 2 MiB of JSON, measured as UTF-8 bytes (CN-IU3; BR4.2). */
export const LABEL_DRAFT_MAX_BYTES = 2_097_152;

/**
 * A label draft (CN-IU3; BR4.2): a work in progress, so a loose shape. The label envelope's three
 * parts are each optional and their contents are not checked; the strict envelope applies only at
 * `submitLabels`. The JSON is at most LABEL_DRAFT_MAX_BYTES, checked by the unit (DRAFT_TOO_LARGE).
 */
export const LabelDraft = z.strictObject({
  schemaVersion: z.literal(1).optional(),
  labelledBill: z.record(z.string(), z.unknown()).optional(),
  pageLines: z.array(z.unknown()).max(1000).optional(),
  issueLabels: z.array(z.unknown()).max(64).optional(),
});

/**
 * Input of `saveLabelDraft` (C14 additive; CN-IU3). `revision` is the one the page last read: `0`
 * creates only, `n` replaces revision `n` only (DRAFT_STALE otherwise). `staffSessionId` keeps the
 * once-per-session access-log marker (NFR8.3 (4)); the route sets it, a body may not.
 */
export const SaveLabelDraftInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId,
  testBillId: ids.TestBillId,
  revision: z.int().min(0).max(1_000_000_000),
  draft: LabelDraft,
});

/**
 * Input of the C14 list of test bills: a page of at most 200 rows, by keyset. The filters (internal-ui
 * CN-IU7, additive) are applied in the store's query: `state`, `source`, `realOnly` (consented and
 * beta bills only) and `ownLabel` (whether the caller has submitted a label of the bill).
 */
export const ListTestBillsInput = z.strictObject({
  staffId: ids.StaffId,
  after: ids.TestBillId.optional(),
  limit: z.int().min(1).max(200).optional(),
  state: z.enum(TEST_BILL_STATES).optional(),
  source: z.enum(TEST_BILL_SOURCES).optional(),
  realOnly: z.boolean().optional(),
  ownLabel: z.enum(["missing", "submitted"]).optional(),
});

/** Input of `readPage` (C14 additive): one redacted page's picture, by page number. */
export const ReadTestPageInput = z.strictObject({
  staffId: ids.StaffId,
  testBillId: ids.TestBillId,
  page: z.int().min(1).max(MAX_TEST_BILL_PAGES),
});

/** Input of the C14 reads that name no bill (coverage report, residency decision). */
export const TestSetStaffInput = z.strictObject({ staffId: ids.StaffId });

/**
 * Input schema of `withdraw` (C14 test-set-quality); strict, an unknown field is VALIDATION_FAILED
 * (NFR7.1, NFR7.2). With `referenceCode` the request is the contributor's, for one bill of that
 * consent (BR6.6; CN-39, additive); without it staff withdraw the bill (a synthetic bill).
 */
export const WithdrawInput = z.strictObject({
  staffId: ids.StaffId,
  testBillId: ids.TestBillId,
  referenceCode: ReferenceCode.optional(),
});
/**
 * Input of `withdrawByReferenceCode` (C14 additive, CN-39; BR6.6): every bill of the consent the
 * code names, and the consent marked withdrawn. Ops with a recent second factor.
 */
export const WithdrawByReferenceCodeInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId.optional(),
  referenceCode: ReferenceCode,
});
/** Input of `completeRedaction` (C14 additive, CN-39; BR2.6): the beta bill's real coverage. */
export const CompleteRedactionInput = z.strictObject({
  staffId: ids.StaffId,
  testBillId: ids.TestBillId,
  coverage: TestBillCoverage,
});
/** What `acceptBetaOriginal` answers (C6 additive, CN-41; BR3.3). */
export const AcceptBetaOriginalAnswer = z.strictObject({
  testBillId: ids.TestBillId,
  referenceCode: z.string().regex(/^[A-Za-z0-9]{10}$/),
});
/**
 * Input schema of `importAccuracyRun` (C14): the parsed C5 result file. `file` is read by the
 * version-first reader (BR7.1: `readVersioned("accuracy-run-result", …)`), not by this schema, so a
 * file of an unknown version answers SCHEMA_VERSION_UNKNOWN rather than a shape error.
 */
export const ImportAccuracyRunInput = z.strictObject({ staffId: ids.StaffId, file: z.unknown() });
/**
 * Input schema of `promote` (C14 test-set-quality); strict, an unknown field is VALIDATION_FAILED
 * (NFR7.1, NFR7.2). Ops with a recent second factor (BR8.1), so the staff session is passed on.
 */
export const PromoteInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId.optional(),
  checkId: ids.CheckId,
  accuracyRunId: ids.AccuracyRunId,
});
/** Input of the C14 reads that name one accuracy run. */
export const AccuracyRunRefInput = z.strictObject({
  staffId: ids.StaffId,
  accuracyRunId: ids.AccuracyRunId,
});
/** Input of the C14 reads that name one promotion record (`readPromotion`). */
export const PromotionRefInput = z.strictObject({
  staffId: ids.StaffId,
  promotionId: ids.PromotionId,
});
/** The most bills one export may take (scalability design: the whole set is at most 500 bills). */
export const MAX_EXPORT_BILLS = 500;
/**
 * Input schema of `startExport` (C14 additive, CN-TQ2; security-design section 6): ops with a
 * recent second factor names reconciled, in-set real bills, each once.
 */
export const StartExportInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId.optional(),
  testBillIds: z
    .array(ids.TestBillId)
    .min(1)
    .max(MAX_EXPORT_BILLS)
    .refine((list) => new Set(list).size === list.length, "each bill once"),
});
/** Input of the C14 export state read (`readExport`): the building account only (R-13). */
export const ExportRefInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId.optional(),
  exportId: ids.ExportId,
});
/** The most parts an export has: 2 GiB in parts of 4 MiB (security-design section 6). */
export const MAX_EXPORT_PARTS = 512;
/** Input of `readExportPart` (C14 additive, CN-TQ2): one ranged part, numbered from 1. */
export const ExportPartInput = z.strictObject({
  staffId: ids.StaffId,
  staffSessionId: ids.StaffSessionId.optional(),
  exportId: ids.ExportId,
  part: z.int().min(1).max(MAX_EXPORT_PARTS),
});
/** Input schema of `dashboard` (C14 test-set-quality); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const DashboardInput = z.strictObject({ staffId: ids.StaffId });
