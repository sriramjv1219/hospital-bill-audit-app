import "server-only";
import { z } from "zod";
import type { BillReaderAdapter, ScheduledJob } from "@/contracts/types/interfaces/c6";
import { bytes, fraction, ids, versionLabel } from "@/contracts/server/schemas/primitives";
import { BillStage, CheckOutcome, RuleSnapshot } from "@/contracts/server/schemas/shapes";
import {
  CaseConfirmationBody,
  DeclarationBody,
  LineCorrectionBody,
  MarkBody,
  RatingBody,
} from "@/contracts/server/schemas/requests";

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

/** `startSession`: the cookie value, when the browser already holds one (existing live session kept). */
export const StartSessionInput = z
  .strictObject({ cookieValue: z.string().max(64).optional() })
  .optional();
/** Input schema of `resolveSession` (C7 session-privacy); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const ResolveSessionInput = z.strictObject({ cookieValue: z.string().max(64) });
/** Input schema of `recordConsent` (C7 session-privacy); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const RecordConsentInput = z.strictObject({
  sessionId,
  noticeShown: z.boolean(),
  processingConsent: z.boolean(),
  betaConsent: z.boolean().optional(),
});
/** Input schema of `recordDeclaration` (C7 session-privacy); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const RecordDeclarationInput = DeclarationBody.extend({ sessionId });
/** Input schema of `recordStorageConsent` (C7 session-privacy); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const RecordStorageConsentInput = z.strictObject({ sessionId, keep: z.boolean() });
/** Why a session ends: finished, idle or discarded (D-CD13). */
export const EndReason = z.enum(["finished", "idle", "discarded"]);
/** Input schema of `endSession` (C7 session-privacy); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const EndSessionInput = z.strictObject({ sessionId, reason: EndReason });

// ---------- C8 document-intake ----------

/** Input schema of `announceFile` (C8 document-intake); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const AnnounceFileInput = z.strictObject({
  sessionId,
  fileName: z.string().min(1).max(255),
  sizeBytes: z.int().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  mediaType: z.string().min(3).max(100),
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
/** Input schema of `unlockPdf` (C8 document-intake); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const UnlockPdfInput = z.strictObject({
  sessionId,
  fileId: ids.FileId,
  password: z.string().min(1).max(1024),
});
/** Input schema of `setDocumentType` (C8 document-intake); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const SetDocumentTypeInput = z.strictObject({
  sessionId,
  fileId: ids.FileId,
  documentType: z.string().min(1).max(64),
});
/** Input schema of `setBillStage` (C8 document-intake); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const SetBillStageInput = z.strictObject({ sessionId, billStage: BillStage });
/** Input schema of `pageRef` (C8 document-intake); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const PageRefInput = z.strictObject({ sessionId, pageId: ids.PageId });
/** Input schema of `recordPageQuality` (C8 document-intake); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const RecordPageQualityInput = z.strictObject({
  sessionId,
  pageId: ids.PageId,
  legibility: fraction,
  pageOfPage: z
    .strictObject({ current: z.int().min(1).optional(), total: z.int().min(1).optional() })
    .optional(),
});

// ---------- C9 case-processing ----------

/** Input schema of `startJob` (C9 case-processing); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const StartJobInput = z.strictObject({
  sessionId,
  from: z.enum(["read", "checks"]),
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
/** `billStage` is optional: the skeleton never asks "When are you checking?". */
export const BuildBillModelInput = z.strictObject({
  sessionId,
  snapshot: RuleSnapshot,
  billStage: BillStage.optional(),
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
/** `labelledBill` is owned by bill-analysis' Functional Design (accuracy-runner only). */
export const RunChecksOnLabelledInput = z.strictObject({
  labelledBill: z.record(z.string(), z.unknown()),
  snapshot: RuleSnapshot,
});

// ---------- C11 findings-report ----------

/** Input schema of `buildFindings` (C11 findings-report); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const BuildFindingsInput = z.strictObject({
  sessionId,
  outcomes: z.array(CheckOutcome),
  snapshot: RuleSnapshot,
});
/** Input schema of `buildReport` (C11 findings-report); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const BuildReportInput = z.strictObject({ sessionId, snapshot: RuleSnapshot });
/** Input schema of `setMark` (C11 findings-report); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const SetMarkInput = MarkBody.extend({ sessionId, findingId: ids.FindingId });
/** Letter kinds; a minimal list, owned and extended by findings-report's Functional Design. */
export const LetterType = z.enum(["itemised-bill-request", "query", "grievance"]);
/** Input schema of `generateLetter` (C11 findings-report); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const GenerateLetterInput = z.strictObject({ sessionId, letterType: LetterType });
/** Input schema of `checkWording` (C11 findings-report); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const CheckWordingInput = z.strictObject({ text: z.string().max(20_000) });

// ---------- C12 feedback-insights ----------

/** Input schema of `rateFinding` (C12 feedback-insights); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const RateFindingInput = RatingBody.extend({ sessionId, findingId: ids.FindingId });
/** Input schema of `recordPlan` (C12 feedback-insights); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const RecordPlanInput = z.strictObject({ sessionId, answer: z.string().min(1).max(64) });

// ---------- C13 rules-access ----------

/** Input schema of `snapshotAt` (C13 rules-access); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const SnapshotAtInput = z.strictObject({ ruleLibraryVersion: versionLabel });
/** Input schema of `grievanceTimelines` (C13): the same as `snapshotAt` (NFR7.1). */
export const GrievanceTimelinesInput = SnapshotAtInput;
/** Input schema of `proposeChange` (C13 rules-access); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const ProposeChangeInput = z.strictObject({
  staffId: ids.StaffId,
  target: z.string().min(1).max(200),
  after: z.unknown(),
  why: z.string().min(1).max(2000),
  source: z.string().min(1).max(2000),
});
/** Input schema of `approveChange` (C13 rules-access); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const ApproveChangeInput = z.strictObject({ staffId: ids.StaffId, changeId: ids.ChangeId });
/** Input schema of `setCheckLive` (C13 rules-access); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const SetCheckLiveInput = z.strictObject({
  checkId: ids.CheckId,
  promotionRecordId: ids.PromotionId,
});
/** The provider's verified identity; its fields are set with the sign-in standard (C4). */
export const SignInInput = z.strictObject({
  verifiedIdentity: z.strictObject({ subject: z.string().min(1).max(256) }),
});
/** The staff roles (FR15.2). */
export const StaffRole = z.enum(["ops", "domain-admin", "support"]);
/** Input schema of `requireRole` (C13 rules-access); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const RequireRoleInput = z.strictObject({ staffId: ids.StaffId, role: StaffRole });
/** Input schema of `logAccess` (C13 rules-access); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const LogAccessInput = z.strictObject({
  staffId: ids.StaffId,
  action: z.string().min(1).max(64),
  targetType: z.string().min(1).max(64),
  targetId: z.string().min(1).max(64),
});

// ---------- C14 test-set-quality ----------

/** Input schema of `registerTestBill` (C14 test-set-quality); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const RegisterTestBillInput = z.strictObject({
  staffId: ids.StaffId,
  source: z.enum(["consented", "synthetic", "beta"]),
  consent: z.unknown(),
  coverageFields: z.record(z.string(), z.string().max(64)),
});
/** Input schema of `submitLabels` (C14 test-set-quality); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const SubmitLabelsInput = z.strictObject({
  staffId: ids.StaffId,
  testBillId: ids.TestBillId,
  labels: z.unknown(),
});
/** Input schema of `reconcile` (C14 test-set-quality); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const ReconcileInput = z.strictObject({
  staffId: ids.StaffId,
  testBillId: ids.TestBillId,
  resolution: z.unknown(),
  reason: z.string().min(1).max(2000),
});
/** Input schema of `withdraw` (C14 test-set-quality); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const WithdrawInput = z.strictObject({ staffId: ids.StaffId, testBillId: ids.TestBillId });
/** `file` is read by the version-first reader (BR4.1, BR4.2), not by this schema. */
export const ImportAccuracyRunInput = z.strictObject({ staffId: ids.StaffId, file: z.unknown() });
/** Input schema of `promote` (C14 test-set-quality); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const PromoteInput = z.strictObject({
  staffId: ids.StaffId,
  checkId: ids.CheckId,
  accuracyRunId: ids.AccuracyRunId,
});
/** Input schema of `dashboard` (C14 test-set-quality); strict, an unknown field is VALIDATION_FAILED (NFR7.1, NFR7.2). */
export const DashboardInput = z.strictObject({ staffId: ids.StaffId });
