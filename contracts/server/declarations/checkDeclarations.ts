import "server-only";
import { z } from "zod";

/*
 * The check and analysis-setting declarations (rules-access entities.md CheckDeclaration,
 * ThresholdDeclaration and AnalysisSettingDeclaration; change note CN-13). A check is named once
 * here; bill-analysis reads its code from `units/bill-analysis`, rules-access reads these
 * declarations only to validate edits and to add or retire stored rows (BR4.2, BR4.3), and snapshot
 * building never reads them (BR5.3). Written only by a change to the contracts unit, in the same
 * commit as the check's code; a drift test in bill-analysis keeps the two lists equal.
 */

/** The value types a threshold or an analysis setting may have (rules-access BR1.8, BR4.4). */
export const SETTING_TYPES = ["whole-number", "decimal", "paise", "text"] as const;
/** A setting value type. */
export type SettingType = (typeof SETTING_TYPES)[number];

const settingKey = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9._-]*$/);
const startingValue = z.union([z.number(), z.string().min(1).max(200)]);

/** One threshold a check reads, with the values that make sense for it. */
export const ThresholdDeclaration = z.strictObject({
  key: settingKey,
  type: z.enum(SETTING_TYPES),
  unit: z.string().min(1).max(32).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  startingValue,
});
/** A threshold declaration. */
export type ThresholdDeclaration = z.output<typeof ThresholdDeclaration>;

/** The families a check may belong to. */
export const CHECK_FAMILIES = [
  "CAL",
  "DUP",
  "LOS",
  "RM",
  "RX",
  "CON",
  "IMP",
  "PKG",
  "DOC",
  "CLN",
] as const;

/**
 * The class a check's findings are measured against (test-set-quality functional-spec section 10,
 * Q6 A; change note CN-46): `likely-error` and `worth-asking` as bill-analysis defines them, and
 * `no-class` for a check whose class is decided per result or that only explains. The promotion
 * gate's precision target follows it: 75% for `worth-asking`, otherwise 90% (BR8.4). A drift test
 * keeps every declaration's class equal to bill-analysis's `checkClasses` (CN-17).
 */
export const CHECK_CLASSES = ["likely-error", "worth-asking", "no-class"] as const;
/** A check's class. */
export type CheckClass = (typeof CHECK_CLASSES)[number];

/** A check declared in the contracts unit: ID, family, name, class and each threshold it reads. */
export const CheckDeclaration = z.strictObject({
  checkId: z.string().regex(/^chk_[a-z0-9]+(?:-[a-z0-9]+)*$/),
  family: z.enum(CHECK_FAMILIES),
  name: z.string().min(1).max(200),
  checkClass: z.enum(CHECK_CLASSES),
  thresholds: z.array(ThresholdDeclaration).max(32),
});
/** A check declaration. */
export type CheckDeclaration = z.output<typeof CheckDeclaration>;

type Row = readonly [
  code: string,
  family: (typeof CHECK_FAMILIES)[number],
  name: string,
  checkClass: CheckClass,
];

// The 33 checks of bill-analysis (functional-spec.md section 10). None reads a per-check threshold
// yet: their numbers are analysis settings below, so every `thresholds` list is empty.
const ROWS: readonly Row[] = [
  ["CAL-01", "CAL", "Line amount matches quantity times rate", "likely-error"],
  ["CAL-02", "CAL", "Section subtotal matches its lines", "likely-error"],
  ["CAL-03", "CAL", "Bill total matches its subtotals", "likely-error"],
  ["CAL-04", "CAL", "Discount matches its stated rate", "likely-error"],
  ["CAL-06", "CAL", "Advances and receipts are credited", "likely-error"],
  ["CAL-07", "CAL", "Balance due matches the bill total", "likely-error"],
  ["DUP-01", "DUP", "Same item charged twice on one bill", "no-class"],
  ["DUP-03", "DUP", "Same investigation repeated within a window", "worth-asking"],
  ["DUP-04", "DUP", "Too many consultant visits in one day", "worth-asking"],
  ["DUP-05", "DUP", "Package and itemised services both charged", "worth-asking"],
  ["DUP-06", "DUP", "Same item on the main bill and a pharmacy bill", "likely-error"],
  ["DUP-07", "DUP", "Interim bill counted twice in the final bill", "likely-error"],
  ["LOS-01", "LOS", "Room and ICU days exceed the days of stay", "likely-error"],
  ["LOS-03", "LOS", "Charge dated outside the stay", "likely-error"],
  ["RM-02", "RM", "Room rate differs within one category", "likely-error"],
  ["RX-01", "RX", "Medicine charged above its printed MRP", "likely-error"],
  ["RX-02", "RX", "Medicine charged above its NPPA ceiling", "likely-error"],
  ["RX-03", "RX", "Same medicine at different rates", "likely-error"],
  ["CON-03", "CON", "Consumable quantity above its typical range", "worth-asking"],
  ["CON-04", "CON", "Consumable charged above its printed MRP", "likely-error"],
  ["IMP-02", "IMP", "Implant above its device cap", "likely-error"],
  ["PKG-01", "PKG", "Package price differs from the stated price", "no-class"],
  ["PKG-02", "PKG", "Itemised line the package already includes", "worth-asking"],
  ["PKG-03", "PKG", "Room days beyond the package days", "worth-asking"],
  ["DOC-01", "DOC", "Summary bill given without the itemised bill", "no-class"],
  ["DOC-02", "DOC", "Missing page or carry-forward mismatch", "no-class"],
  ["DOC-03", "DOC", "Patient details differ between documents", "worth-asking"],
  ["DOC-04", "DOC", "Admission or discharge dates differ between documents", "worth-asking"],
  ["DOC-05", "DOC", "Implant billed with no implant invoice", "no-class"],
  ["DOC-06", "DOC", "Drug lines missing batch, MRP or quantity", "no-class"],
  ["DOC-07", "DOC", "Discharge summary missing key details", "no-class"],
  ["DOC-08", "DOC", "Receipts do not add up to the amount paid", "worth-asking"],
  ["CLN-01", "CLN", "Item restricted to another gender or age band", "worth-asking"],
];

/** Every declared check, in code order (the 33 of bill-analysis). */
export const CHECK_DECLARATIONS: readonly CheckDeclaration[] = Object.freeze(
  ROWS.map(([code, family, name, checkClass]) =>
    Object.freeze({
      checkId: `chk_${code.toLowerCase()}`,
      family,
      name,
      checkClass,
      thresholds: Object.freeze([]) as unknown as ThresholdDeclaration[],
    }),
  ),
);

/** A setting bill-analysis reads from the reference lists, with its type, unit, range and starting value. */
export const AnalysisSettingDeclaration = z.strictObject({
  key: settingKey,
  type: z.enum(SETTING_TYPES),
  unit: z.string().min(1).max(32).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  /** Absent for a setting with no production value until rules-access sets one. */
  startingValue: startingValue.optional(),
});
/** An analysis-setting declaration. */
export type AnalysisSettingDeclaration = z.output<typeof AnalysisSettingDeclaration>;

/** The scalar analysis settings of `AnalysisSettings` (snapshotContent.ts), with their ranges. */
export const ANALYSIS_SETTING_DECLARATIONS: readonly AnalysisSettingDeclaration[] = Object.freeze([
  { key: "lowConfidenceNumbers", type: "decimal", min: 0, max: 1, startingValue: 0.85 },
  { key: "lowConfidenceText", type: "decimal", min: 0, max: 1, startingValue: 0.7 },
  { key: "pageLegibilityMin", type: "decimal", min: 0, max: 1, startingValue: 0.4 },
  {
    key: "calculationTolerancePaise",
    type: "paise",
    unit: "paise",
    min: 0,
    max: 1_000_000,
    startingValue: 100,
  },
  {
    key: "priceTolerancePaise",
    type: "paise",
    unit: "paise",
    min: 0,
    max: 1_000_000,
    startingValue: 0,
  },
  { key: "nearDuplicatePageShare", type: "decimal", min: 0, max: 1, startingValue: 0.9 },
  { key: "dayConvention", type: "text", startingValue: "calendar-days-inclusive" },
  { key: "maxConsultantVisitsPerDay", type: "whole-number", unit: "visits", min: 1, max: 100 },
  {
    key: "repeatInvestigationWindowDays",
    type: "whole-number",
    unit: "days",
    min: 1,
    max: 365,
  },
]);
