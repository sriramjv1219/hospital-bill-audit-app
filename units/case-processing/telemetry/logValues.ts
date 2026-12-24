// The value checks case-processing registers with the contracts logger (change note CN-CP5 as
// extended; observability-design section 5; code-generation Step 3). A label with no accepting
// check is dropped by the logger, so only these values of `reasonCode`, `billKind`, `jobKind` and
// `fromStep` ever reach a log line from this unit.
import "@/units/case-processing/boundary";
import { registerLogValueValidator } from "@/contracts/server/log/logger";
import {
  BILL_KINDS,
  FAILURE_CODES,
  JOB_KINDS,
  START_STEPS,
} from "@/units/case-processing/model/records";

/** The reason codes this unit logs: its failure codes, and SESSION_INVALID for a refused late write. */
export const LOGGED_REASON_CODES = [...FAILURE_CODES, "SESSION_INVALID"] as const;

const oneOf =
  (values: readonly string[]) =>
  (value: string): boolean =>
    values.includes(value);

/** Registers the unit's value checks; registering again replaces only this unit's checks. */
export function registerCaseProcessingLogValues(): void {
  registerLogValueValidator("case-processing", "reasonCode", oneOf(LOGGED_REASON_CODES));
  registerLogValueValidator("case-processing", "billKind", oneOf(BILL_KINDS));
  registerLogValueValidator("case-processing", "jobKind", oneOf(JOB_KINDS));
  registerLogValueValidator("case-processing", "fromStep", oneOf(START_STEPS));
}
