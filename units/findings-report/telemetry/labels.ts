import "@/units/findings-report/boundary";
import { registerLogValueValidator } from "@/contracts/server/log/logger";
import { LETTER_TYPES, RUN_PURPOSES } from "@/contracts/server/schemas/reportContent";
import { GRIEVANCE_STEP_KEYS } from "@/contracts/server/vocabulary/vocabulary";

/*
 * The value checks for findings-report's five log labels (change note CN-23; security-design
 * section 9), under this unit's name (change note CN-29). It never registers `checkId`:
 * bill-analysis already registers the check-ID list the findings' check IDs come from.
 */

/**
 * The field names a withheld finding may name (R-25): the eight finding fields, `lineShares`, and
 * the result fact names the check profiles read. Never bill content.
 */
export const WITHHELD_FIELD_NAMES = [
  "checkId",
  "category",
  "findingClass",
  "confidence",
  "affectedAmount",
  "evidence",
  "route",
  "explanation",
  "lineShares",
  "profile",
  "wording",
  "reference",
  "days",
  "billedDays",
  "quantity",
  "rate",
  "lowestRate",
  "discountRate",
  "packageDays",
  "visits",
  "dailyLimit",
] as const;

/** The letter template IDs: one per letter type, `letter-<type>` (the catalogue's naming). */
export const TEMPLATE_IDS: readonly string[] = LETTER_TYPES.map((type) => `letter-${type}`);

/** Registers the five label checks (CN-23). Safe to call more than once. */
export function registerFindingsReportLabels(): void {
  const fieldNames = new Set<string>(WITHHELD_FIELD_NAMES);
  const templates = new Set<string>(TEMPLATE_IDS);
  const steps = new Set<string>(GRIEVANCE_STEP_KEYS);
  const purposes = new Set<string>(RUN_PURPOSES);
  const letters = new Set<string>(LETTER_TYPES);
  registerLogValueValidator("findings-report", "fieldName", (v) => fieldNames.has(v));
  registerLogValueValidator("findings-report", "templateId", (v) => templates.has(v));
  registerLogValueValidator("findings-report", "stepKey", (v) => steps.has(v));
  registerLogValueValidator("findings-report", "runPurpose", (v) => purposes.has(v));
  registerLogValueValidator("findings-report", "letterType", (v) => letters.has(v));
}
