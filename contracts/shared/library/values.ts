import { z } from "zod";
import { ANALYSIS_SETTING_DECLARATIONS } from "@/contracts/shared/library/analysisSettings";
import { calendarDate } from "@/contracts/shared/library/dates";
import { StaffId } from "@/contracts/shared/library/ids";
import {
  CATALOGUE_KINDS,
  Category,
  DEVICE_KINDS,
  FEE_TYPES,
  GrievanceStepKey,
  type ReferenceListName,
} from "@/contracts/shared/library/vocabulary";

/*
 * The value schemas of the rule library's editable items, browser-safe (change note CN-IU6;
 * internal-ui security-design section 16). They moved here from `units/rules-access/model/values.ts`,
 * `library.ts` and `common.ts` with no change in behaviour; those files re-export every name, and
 * rules-access checks every edit against them. The internal pages read the same schemas to build the
 * one-item forms and the CSV templates, so the browser and the server check against one definition.
 * Every value is typed data: no field can hold a function, a script or a rule language (BR4.9). A
 * money value is a whole number of paise (BR1.8).
 */

const key = z.string().min(1).max(64);
/** Keys that would collide with object internals when a list is published as a record. */
const RESERVED_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
/** A reference-item key: letters, digits and a few separators, never a slash (the list is the part before it). */
export const ReferenceKey = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._:+-]+$/)
  .refine((value) => !RESERVED_KEYS.has(value), { message: "reserved key" });
/** A catalogue entry ID (entities.md CatalogueEntry.catalogueEntryId). */
export const CatalogueEntryKey = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._-]+$/)
  .refine((value) => !RESERVED_KEYS.has(value), { message: "reserved key" });

const text200 = z.string().min(1).max(200);

const gender = z.enum(["female", "male", "other"]);

/** The `value` of a reference item, by list (BR1.8). */
export const REFERENCE_VALUES: Record<Exclude<ReferenceListName, "analysis-setting">, z.ZodType> = {
  "nppa-ceiling": z.strictObject({ ceilingPaisePerUnit: z.int().min(0).max(100_000_000_000) }),
  "nppa-device-cap": z.strictObject({ capPaise: z.int().min(0).max(100_000_000_000) }),
  "gst-rate": z.strictObject({ rate: z.number().min(0).max(1) }),
  "irdai-list-ii": z.strictObject({ name: text200 }),
  "irdai-list-iii": z.strictObject({ name: text200 }),
  "irdai-list-iv": z.strictObject({ name: text200 }),
  // One of the six ladder step keys (change note CN-21; findings-report R-26, BR13.1).
  "grievance-timeline": z.strictObject({
    step: GrievanceStepKey,
    days: z.int().min(1).max(365),
  }),
  "item-profile-restriction": z.strictObject({
    genders: z.array(gender).min(1).max(3).optional(),
    ageBands: z
      .array(z.string().regex(/^\d{1,3}-\d{1,3}$/))
      .min(1)
      .max(20)
      .optional(),
  }),
  "typical-consumable-quantity": z.strictObject({ maxPerDay: z.number().min(0).max(100_000) }),
  abbreviation: z.strictObject({ expansion: text200 }),
  "keyword-rule": z.strictObject({
    category: Category,
    keywords: z.array(text200).max(200),
    sectionHeadings: z.array(text200).max(100),
  }),
  // Change note CN-31: a known procedure or diagnosis term, its standard name and synonyms.
  "procedure-term": z.strictObject({ name: text200, synonyms: z.array(text200).max(100) }),
  "diagnosis-term": z.strictObject({ name: text200, synonyms: z.array(text200).max(100) }),
};

/** The lists whose items must carry a unit (BR1.8: required for price lists). */
export const LISTS_WITH_UNIT: ReadonlySet<string> = new Set(["nppa-ceiling"]);

/** The value of one reference-item revision: the list's value and an optional unit. */
export function referenceValueSchema(list: string, itemKey: string): z.ZodType | undefined {
  if (list === "analysis-setting") return analysisSettingSchema(itemKey);
  return (REFERENCE_VALUES as Record<string, z.ZodType | undefined>)[list];
}

/** The `{ value }` schema of one analysis setting, typed by its declaration; `undefined` when it is not declared. */
export function analysisSettingSchema(settingKey: string): z.ZodType | undefined {
  const declaration = ANALYSIS_SETTING_DECLARATIONS.find((d) => d.key === settingKey);
  if (!declaration) return undefined;
  let value: z.ZodType;
  if (declaration.type === "text") {
    value =
      declaration.key === "dayConvention"
        ? z.enum(["calendar-days-inclusive"])
        : z.string().min(1).max(200);
  } else {
    const whole = declaration.type !== "decimal";
    let number = whole ? z.int() : z.number();
    if (declaration.min !== undefined) number = number.min(declaration.min);
    if (declaration.max !== undefined) number = number.max(declaration.max);
    value = number;
  }
  return z.strictObject({ value });
}

/** One reference-item revision's stored value: `{ value, unit? }`. */
export const ReferenceItemValue = z.strictObject({
  value: z.record(z.string(), z.unknown()),
  unit: z.string().min(1).max(32).optional(),
});

/** The value of one catalogue-entry revision (entities.md CatalogueEntry, without provenance). */
export const CatalogueValue = z
  .strictObject({
    kind: z.enum(CATALOGUE_KINDS),
    standardName: text200,
    category: Category,
    synonyms: z.array(text200).max(100),
    hospitalCodes: z.array(z.strictObject({ hospital: text200, code: key })).max(200),
    genericName: z.string().min(1).max(200).optional(),
    strength: z.string().min(1).max(100).optional(),
    dosageForm: z.string().min(1).max(100).optional(),
    // Added to the stored shape so the published `drug` keeps what the price checks need: the pack
    // size and the NPPA ceiling it prices against, stored as `ceilingRef` and published as the
    // `ceilingKey` the reader expects (a design point for the approver).
    brand: z.string().min(1).max(200).optional(),
    packSize: z.number().positive().max(100_000).optional(),
    ceilingRef: z.string().min(1).max(64).optional(),
    irdaiListRef: z.enum(["I", "II", "III", "IV"]).optional(),
    maxPerDay: z.int().min(1).max(100).optional(),
    deviceKind: z.enum(DEVICE_KINDS).optional(),
    capKey: key.optional(),
    feeType: z.enum(FEE_TYPES).optional(),
    profileRestriction: z.record(key, text200).optional(),
  })
  .refine(
    (v) =>
      v.genericName !== undefined ||
      (v.strength === undefined &&
        v.dosageForm === undefined &&
        v.brand === undefined &&
        v.packSize === undefined &&
        v.ceilingRef === undefined),
    { message: "drug details need a generic name", path: ["genericName"] },
  );
/** A catalogue value. */
export type CatalogueValue = z.output<typeof CatalogueValue>;

/**
 * The value of one labelling-settings revision (entities.md LabellingSettings; BR8.1): the 21
 * categories, whether a medical-need finding is Complex, and an optional Complex value threshold in
 * whole paise, set or removed by a normal change (BR8.2).
 */
export const LabellingValue = z.strictObject({
  complexCategories: z.array(Category).max(21),
  medicalNecessityIsComplex: z.boolean(),
  complexValueThreshold: z.int().min(0).max(100_000_000_000).optional(),
});
/** A labelling-settings value. */
export type LabellingValue = z.output<typeof LabellingValue>;

/** The four provenance field names, in form and template order (BR1.1). */
export const PROVENANCE_FIELDS = ["source", "effectiveFrom", "owner", "reviewDate"] as const;

/** The five provenance fields every revision carries (BR1.1); `version` is the revision itself. */
export const Provenance = z
  .strictObject({
    source: z.string().min(1).max(500),
    effectiveFrom: calendarDate,
    owner: StaffId,
    reviewDate: calendarDate,
  })
  .refine((p) => p.reviewDate >= p.effectiveFrom, {
    message: "reviewDate is before effectiveFrom (BR1.3)",
    path: ["reviewDate"],
  });
/** Provenance fields. */
export type Provenance = z.output<typeof Provenance>;

/** Splits a reference-item target key `list/key`; `undefined` when it has no list part. */
export function splitReferenceKey(targetKey: string): { list: string; key: string } | undefined {
  const index = targetKey.indexOf("/");
  if (index <= 0 || index === targetKey.length - 1) return undefined;
  return { list: targetKey.slice(0, index), key: targetKey.slice(index + 1) };
}
