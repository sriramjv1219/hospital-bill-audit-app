/**
 * Typed identifiers (entities.md "Identifiers"; BR3.1, BR3.2, CN-3).
 *
 * Client-safe: type declarations only (NFR7.6). The runtime checks and the generator
 * live in `contracts/server/schemas/primitives.ts` and `contracts/server/ids`.
 */
import type { z } from "zod";

/** The 26 kinds of ID that cross unit boundaries (`BillDocumentId` added by CN-8; `StaffSessionId` and `AccessLogId` by CN-13; `UploadId`, `ContributorConsentId` and `ExportId` by CN-47; `DocumentId` and `ChecklistId` by document-intake CN-DI3). */
export type IdKind =
  | "SessionId"
  | "FileId"
  | "PageId"
  | "CaseId"
  | "LineId"
  | "CorrectionId"
  | "ExtractionId"
  | "JobId"
  | "CheckRunId"
  | "FindingId"
  | "ReportId"
  | "StaffId"
  | "TestBillId"
  | "ChangeId"
  | "AccuracyRunId"
  | "PromotionId"
  | "BetaConsentId"
  | "BillDocumentId"
  | "CheckId"
  | "StaffSessionId"
  | "AccessLogId"
  | "UploadId"
  | "ContributorConsentId"
  | "ExportId"
  | "DocumentId"
  | "ChecklistId";

/**
 * An ID of one kind. The brand makes each kind its own type, so a `LineId` cannot be
 * passed where a `FindingId` is expected (BR3.1). The wire form is still a string.
 */
export type Id<K extends IdKind> = string & z.$brand<K>;

/** Typed ID of kind `SessionId`: prefix `ses_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type SessionId = Id<"SessionId">;
/** Typed ID of kind `FileId`: prefix `fil_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type FileId = Id<"FileId">;
/** Typed ID of kind `PageId`: prefix `pag_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type PageId = Id<"PageId">;
/** Typed ID of kind `CaseId`: prefix `cas_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type CaseId = Id<"CaseId">;
/** Typed ID of kind `LineId`: prefix `lin_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type LineId = Id<"LineId">;
/** Typed ID of kind `CorrectionId`: prefix `cor_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type CorrectionId = Id<"CorrectionId">;
/** Typed ID of kind `ExtractionId`: prefix `ext_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type ExtractionId = Id<"ExtractionId">;
/** Typed ID of kind `JobId`: prefix `job_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type JobId = Id<"JobId">;
/** Typed ID of kind `CheckRunId`: prefix `crn_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type CheckRunId = Id<"CheckRunId">;
/** Typed ID of kind `FindingId`: prefix `fnd_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type FindingId = Id<"FindingId">;
/** Typed ID of kind `ReportId`: prefix `rep_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type ReportId = Id<"ReportId">;
/** Typed ID of kind `StaffId`: prefix `stf_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type StaffId = Id<"StaffId">;
/** Typed ID of kind `TestBillId`: prefix `tbl_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type TestBillId = Id<"TestBillId">;
/** Typed ID of kind `ChangeId`: prefix `chg_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type ChangeId = Id<"ChangeId">;
/** Typed ID of kind `AccuracyRunId`: prefix `arn_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type AccuracyRunId = Id<"AccuracyRunId">;
/** Typed ID of kind `PromotionId`: prefix `prm_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type PromotionId = Id<"PromotionId">;
/** Typed ID of kind `BetaConsentId`: prefix `bcn_` plus 22 URL-safe characters from 16 secure random bytes; not interchangeable with another kind (BR3.1, BR3.2). */
export type BetaConsentId = Id<"BetaConsentId">;
/** Typed ID of kind `BillDocumentId`: prefix `bdc_` plus 22 URL-safe characters from 16 secure random bytes; session-scoped, never in a URL path (change note CN-8; BR3.1, BR3.2). */
export type BillDocumentId = Id<"BillDocumentId">;
/** A named, stable rule-library key; not a secret and grants nothing by itself (BR3.5). */
export type CheckId = Id<"CheckId">;
/** Typed ID of kind `StaffSessionId`: prefix `sts_` plus 22 URL-safe characters from 16 secure random bytes; a non-secret record ID that is never the cookie value (change note CN-13; BR3.1, BR3.2). */
export type StaffSessionId = Id<"StaffSessionId">;
/** Typed ID of kind `AccessLogId`: prefix `alg_` plus 22 URL-safe characters from 16 secure random bytes; names one access-log entry (change note CN-13; BR3.1, BR3.2). */
export type AccessLogId = Id<"AccessLogId">;
/** Typed ID of kind `UploadId`: prefix `upl_` plus 22 URL-safe characters; one redacted-page upload session of the test set, carried in its chunk paths (change note CN-47; test-set-quality CN-TQ1). */
export type UploadId = Id<"UploadId">;
/** Typed ID of kind `ContributorConsentId`: prefix `ccn_` plus 22 URL-safe characters; one contributor's consent behind real test bills, never in a URL path (change note CN-47). */
export type ContributorConsentId = Id<"ContributorConsentId">;
/** Typed ID of kind `ExportId`: prefix `exp_` plus 22 URL-safe characters; one export archive for an accuracy run (change note CN-47; test-set-quality CN-TQ2). */
export type ExportId = Id<"ExportId">;
/** Typed ID of kind `DocumentId`: prefix `doc_` plus 22 URL-safe characters; one document as the family gave it, a PDF or the photos of one camera run (document-intake change note CN-DI3). */
export type DocumentId = Id<"DocumentId">;
/** Typed ID of kind `ChecklistId`: prefix `dcl_` plus 22 URL-safe characters; a session's document checklist, never in a URL path (document-intake CN-DI3; `chk_` is CheckId's prefix). */
export type ChecklistId = Id<"ChecklistId">;
