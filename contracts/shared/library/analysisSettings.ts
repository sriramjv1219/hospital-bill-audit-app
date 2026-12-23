import { z } from "zod";

/*
 * The analysis-setting declarations, browser-safe (change note CN-IU6; internal-ui security-design
 * section 16). They moved here from `contracts/server/declarations/checkDeclarations.ts` with no
 * change of meaning; that file re-exports every name. The internal pages read them to type the
 * analysis-setting list's `value` column and form field per item key (NFR7.6 (4)).
 */

/** The value types a threshold or an analysis setting may have (rules-access BR1.8, BR4.4). */
export const SETTING_TYPES = ["whole-number", "decimal", "paise", "text"] as const;
/** A setting value type. */
export type SettingType = (typeof SETTING_TYPES)[number];

/** A setting or threshold key. */
export const settingKey = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9._-]*$/);
/** A declared starting value. */
export const startingValue = z.union([z.number(), z.string().min(1).max(200)]);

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
