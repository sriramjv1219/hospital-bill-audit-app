import "server-only";
import { registerLogValueValidator } from "@/contracts/server/log/logger";
import { CHECK_REASONS_NOT_RUN } from "@/contracts/server/schemas/shapes";
import type { ApprovedReaderList } from "@/units/bill-analysis/model/approvedReader";
import { CHECK_IDS } from "@/units/bill-analysis/checks/checkIds";
import { REPLACEMENT_REASONS } from "@/units/bill-analysis/reading/pool";

/** The could-not-run reasons (entities.md CheckOutcome `reasonNotRun`; one list, in contracts). */
export const REASONS_NOT_RUN = CHECK_REASONS_NOT_RUN;

/** Every reason code a bill-analysis log line may carry: could-not-run reasons and pool causes. */
export const REASON_CODES: readonly string[] = [...REASONS_NOT_RUN, ...REPLACEMENT_REASONS];

/**
 * Registers this unit's label checks with the allow-list logger (security-design.md section 6;
 * NFR Design R-10): a reader name or version only when it is on the approved-reader list, a check
 * ID only when it is one of the 33, a reason code only from the fixed lists. Anything else is
 * dropped, so a label can never carry free text from a bill (NFR8.1).
 */
export function registerBillAnalysisLabels(approved: ApprovedReaderList): void {
  const names = new Set<string>();
  const versions = new Set<string>();
  for (const reader of approved.readers) {
    names.add(reader.name);
    versions.add(reader.version);
  }
  // A gateway combining readers is named with "+" (change note CN-10).
  registerLogValueValidator("bill-analysis", "readerName", (value) =>
    value.split("+").every((part) => names.has(part)),
  );
  registerLogValueValidator("bill-analysis", "readerVersion", (value) => versions.has(value));
  const checkIds = new Set(CHECK_IDS);
  registerLogValueValidator("bill-analysis", "checkId", (value) => checkIds.has(value));
  const reasons = new Set(REASON_CODES);
  registerLogValueValidator("bill-analysis", "reasonCode", (value) => reasons.has(value));
}
