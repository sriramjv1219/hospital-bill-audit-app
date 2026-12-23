import "@/units/test-set-quality/boundary";
import { registerLogValueValidator } from "@/contracts/server/log/logger";

/*
 * The value checks for test-set-quality's log labels (observability-design section 1; change note
 * CN-48). They are registered under this unit's name, beside the other units' checks. A label is
 * kept only when its value is one of these fixed words, so no bill content, reference code, file
 * name or free text reaches a log line (BR11.4, NFR18.4).
 */

/** The operations a `test-set.request` line names: one per C14 operation and the health probe. */
export const TEST_SET_OPERATIONS = [
  "registerTestBill",
  "registerSyntheticSet",
  "recordResidencyDecision",
  "readResidencyDecision",
  "listTestBills",
  "readTestBill",
  "coverageReport",
  "createUpload",
  "putChunk",
  "completeUpload",
  "readPage",
  "confirmIdentifierCheck",
  "submitLabels",
  "readLabellingData",
  "readLabels",
  "readDifferences",
  "reconcile",
  "withdraw",
  "withdrawByReferenceCode",
  "listQuarantine",
  "readQuarantinePage",
  "completeRedaction",
  "acceptBetaOriginal",
  "importAccuracyRun",
  "promote",
  "dashboard",
  "health",
  // Bolt 26 (CN-39): run and promotion reads, and the export.
  "listAccuracyRuns",
  "readAccuracyRun",
  "listPromotions",
  "readPromotion",
  "startExport",
  "readExport",
  "readExportPart",
  // internal-ui CN-IU3: label drafts.
  "readLabelDraft",
  "saveLabelDraft",
  "discardLabelDraft",
] as const;
/** An operation a `test-set.request` line names. */
export type TestSetOperation = (typeof TEST_SET_OPERATIONS)[number];

/** The outcomes a test-set line carries: `ok`, a renderer outcome, a health answer or an error code. */
export const TEST_SET_OUTCOMES = [
  "ok",
  "refused",
  "timeout",
  "memory",
  "degraded",
  "VALIDATION_FAILED",
  "UNLISTED_FIELD",
  "SCHEMA_VERSION_UNKNOWN",
  "NOT_FOUND",
  "ROLE_DENIED",
  "STEP_UP_REQUIRED",
  "STORE_UNAVAILABLE",
  "REAL_BILLS_NOT_ALLOWED",
  "BETA_OFF",
  "SAME_PERSON",
  "LABELS_COMPLETE",
  "LABELS_INCOMPLETE",
  "ALREADY_RECONCILED",
  "ALREADY_IN_FORCE",
  "NOT_IMPLEMENTED",
  "INTERNAL",
  // Bolt 25: a sink retry, job outcomes and the kinds of file deletion (BR11.6).
  "retry",
  "failed",
  "withdrawal",
  "redaction",
  "orphan",
  "identifier-found",
  "quarantine-expired",
  "archive-withdrawn",
  "archive-expired",
  "upload-abandoned",
  "lost-in-restore",
  // Bolt 26: the new codes, a promotion record's states and reasons, an archive's states.
  "RUN_BILLS_INVALID",
  "ALREADY_IMPORTED",
  "SERVICE_NOT_APPROVED",
  "LIBRARY_CHANGED",
  "LIBRARY_BUSY",
  "EXPORT_TOO_LARGE",
  "PROMOTION_GATE_FAILED",
  "PROMOTION_REQUIRED",
  "pending",
  "applied",
  "basis-changed",
  "not-applied",
  "building",
  "ready",
  "withdrawn",
  "downloaded",
  "lost",
  // internal-ui CN-IU3: the label-draft refusals.
  "DRAFT_STALE",
  "DRAFT_TOO_LARGE",
] as const;
/** An outcome a test-set line carries. */
export type TestSetOutcome = (typeof TEST_SET_OUTCOMES)[number];

/** Registers this unit's two label checks. Safe to call more than once. */
export function registerTestSetQualityLabels(): void {
  const operations = new Set<string>(TEST_SET_OPERATIONS);
  const outcomes = new Set<string>(TEST_SET_OUTCOMES);
  registerLogValueValidator("test-set-quality", "testSetOperation", (v) => operations.has(v));
  registerLogValueValidator("test-set-quality", "testSetOutcome", (v) => outcomes.has(v));
}
