// The operations of each unit interface, and whether each stand-in leaves it NOT_IMPLEMENTED.
// Checked at compile time to name every method of each interface, so a new operation
// cannot be left out of the shape suite or the log scan.
import type {
  BillAnalysis,
  CaseProcessing,
  DocumentIntake,
  FeedbackInsights,
  FindingsReport,
  SessionPrivacy,
} from "@/contracts/types/interfaces/units";
import type { MethodNames } from "./shapeSuite";

type Exhaustive<All, Listed> = [Exclude<All, Listed>] extends [never] ? true : never;

export const SESSION_PRIVACY = {
  startSession: false,
  resolveSession: false,
  recordConsent: false,
  recordDeclaration: false,
  recordStorageConsent: true,
  touchActivity: false,
  idleStatus: true,
  endSession: false,
  discardEverything: false,
} as const satisfies Record<MethodNames<SessionPrivacy>, boolean>;

// The real document-intake unit (code-generation Step 50) replaced its stand-in as the container's
// C8: none of its operations returns the stand-in's NOT_IMPLEMENTED.
export const DOCUMENT_INTAKE = {
  announceFile: false,
  listFiles: false,
  removeFile: false,
  receivedOffset: false,
  appendChunk: false,
  completeFile: false,
  unlockPdf: false,
  setDocumentType: false,
  keepFile: false,
  billModelInputs: false,
  recordBillModelResults: false,
  setBillStage: false,
  checklist: false,
  pagesToProcess: false,
  pageImage: false,
  recordReadResults: false,
  skipReupload: false,
  releaseOriginal: false,
  deleteSessionData: false,
} as const satisfies Record<
  Exclude<MethodNames<DocumentIntake>, "listSessionKeyedEntities">,
  boolean
>;

/**
 * The document-intake stand-in's operations (its own tests only since document-intake
 * code-generation Step 50, until Step 64 removes it).
 */
export const DOCUMENT_INTAKE_STAND_IN = {
  announceFile: false,
  listFiles: true,
  removeFile: false,
  receivedOffset: false,
  appendChunk: false,
  completeFile: false,
  unlockPdf: true,
  setDocumentType: true,
  // CN-DI2 (document-intake Step 26): the stand-in answers the bill-model inputs and accepts the
  // results, so the skeleton's job keeps running; it never flags a file, so Keep is not built.
  keepFile: true,
  billModelInputs: false,
  recordBillModelResults: false,
  setBillStage: true,
  checklist: false,
  pagesToProcess: false,
  pageImage: false,
  // CN-DI2 (document-intake Step 39): the stand-in accepts every read result so the skeleton's
  // job keeps running; it never asks for a re-upload, so a skip is refused, not NOT_IMPLEMENTED.
  recordReadResults: false,
  skipReupload: false,
  releaseOriginal: false,
  deleteSessionData: false,
} as const satisfies Record<
  Exclude<MethodNames<DocumentIntake>, "listSessionKeyedEntities">,
  boolean
>;

// The real bill-analysis unit (Bolt 2) replaced its stand-in: none of its operations returns
// the stand-in's NOT_IMPLEMENTED. Its own not-yet-built operations are covered in
// tests/unit/bill-analysis/facade.
export const BILL_ANALYSIS = {
  readPage: false,
  buildBillModel: false,
  applyCaseConfirmation: false,
  applyLineCorrection: false,
  runChecks: false,
  runChecksOnLabelled: false,
  viewCase: false,
  viewLines: false,
  consentedExtract: false,
  reportDetails: false,
  deleteSessionData: false,
} as const satisfies Record<
  Exclude<MethodNames<BillAnalysis>, "listSessionKeyedEntities">,
  boolean
>;

export const CASE_PROCESSING = {
  startJob: false,
  retryJob: true,
  progress: false,
  isPreparing: false,
  cancel: false,
  registerScheduledJob: false,
  deleteSessionData: false,
} as const satisfies Record<
  Exclude<MethodNames<CaseProcessing>, "listSessionKeyedEntities">,
  boolean
>;

export const FINDINGS_REPORT = {
  buildFindings: false,
  buildReport: false,
  firstLook: false,
  reportContent: false,
  // The real findings-report unit implements every operation (findings-report plan Step 19).
  setMark: false,
  generateLetter: false,
  checkWording: false,
  consentedExtract: false,
  deleteSessionData: false,
} as const satisfies Record<
  Exclude<MethodNames<FindingsReport>, "listSessionKeyedEntities">,
  boolean
>;

export const FEEDBACK_INSIGHTS = {
  // The real feedback-insights unit implements every operation: the feedback calls from its plan
  // Step 11, the consented record and the quality view from its plan Step 18.
  rateFinding: false,
  clearRating: false,
  recordPlan: false,
  addInsuranceInterest: false,
  storeConsentedRecord: false,
  groupedRatings: false,
  deleteSessionData: false,
} as const satisfies Record<
  Exclude<MethodNames<FeedbackInsights>, "listSessionKeyedEntities">,
  boolean
>;

export const exhaustive: [
  Exhaustive<MethodNames<SessionPrivacy>, keyof typeof SESSION_PRIVACY>,
  Exhaustive<
    MethodNames<DocumentIntake>,
    keyof typeof DOCUMENT_INTAKE | "listSessionKeyedEntities"
  >,
  Exhaustive<MethodNames<BillAnalysis>, keyof typeof BILL_ANALYSIS | "listSessionKeyedEntities">,
  Exhaustive<
    MethodNames<CaseProcessing>,
    keyof typeof CASE_PROCESSING | "listSessionKeyedEntities"
  >,
  Exhaustive<
    MethodNames<FindingsReport>,
    keyof typeof FINDINGS_REPORT | "listSessionKeyedEntities"
  >,
  Exhaustive<
    MethodNames<FeedbackInsights>,
    keyof typeof FEEDBACK_INSIGHTS | "listSessionKeyedEntities"
  >,
] = [true, true, true, true, true, true];
