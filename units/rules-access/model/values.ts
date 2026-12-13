import "server-only";
import { z } from "zod";
import {
  CHECK_DECLARATIONS,
  ANALYSIS_SETTING_DECLARATIONS,
} from "@/contracts/server/declarations/checkDeclarations";
import { calendarDate, ids } from "@/contracts/server/schemas/primitives";
import { CatalogueEntryAsRead } from "@/contracts/server/schemas/snapshotContent";
import {
  CATALOGUE_KINDS,
  Category,
  DEVICE_KINDS,
  FEE_TYPES,
  GrievanceStepKey,
  REFERENCE_LISTS,
  type ReferenceListName,
} from "@/contracts/server/vocabulary/vocabulary";
import type { ItemType } from "@/units/rules-access/model/common";
import { splitReferenceKey } from "@/units/rules-access/model/common";
import { Provenance } from "@/units/rules-access/model/library";

/*
 * The value of each kind of library item, without its provenance (entities.md; BR1.7, BR1.8,
 * BR4.4, BR4.5). Every value is typed data: no field can hold a function, a script or a rule
 * language (BR4.9). A money value is a whole number of paise (BR1.8).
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

/** The value of one check revision (entities.md CheckDefinition). */
export const CheckValue = z
  .strictObject({
    name: z.string().min(1).max(200),
    family: z.string().min(1).max(32),
    state: z.enum(["live", "shadow", "off"]),
    thresholds: z.record(z.string().min(1).max(64), z.union([z.number(), z.string().max(200)])),
    promotionRecordId: ids.PromotionId.optional(),
  })
  .refine((v) => (v.state === "live") === (v.promotionRecordId !== undefined), {
    message: "a live check names its promotion record; a shadow or off one never does (BR4.1)",
  });
/** A check value. */
export type CheckValue = z.output<typeof CheckValue>;

const gender = z.enum(["female", "male", "other"]);

/** The `value` of a reference item, by list (BR1.8). */
const REFERENCE_VALUES: Record<Exclude<ReferenceListName, "analysis-setting">, z.ZodType> = {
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
function referenceValueSchema(list: string, itemKey: string): z.ZodType | undefined {
  if (list === "analysis-setting") return analysisSettingSchema(itemKey);
  return (REFERENCE_VALUES as Record<string, z.ZodType | undefined>)[list];
}

function analysisSettingSchema(settingKey: string): z.ZodType | undefined {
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

/** One problem found in one edit's value: the field and a short fixed reason. */
export interface ValueProblem {
  readonly field: string;
  readonly reason: string;
  /** True when the problem is a missing or unlisted provenance field (BR1.1, BR6.2). */
  readonly missingProvenance?: boolean;
  /** True when the problem is a field the schema does not list (BR6.4). */
  readonly unlisted?: boolean;
}

/** What an edit's `after` holds once split: provenance, the typed value and the problems. */
export interface SplitAfter {
  readonly provenance?: Provenance;
  readonly value?: Record<string, unknown>;
  readonly problems: ValueProblem[];
}

const PROVENANCE_FIELDS = ["source", "effectiveFrom", "owner", "reviewDate"] as const;

function issuesToProblems(error: z.ZodError, prefix = ""): ValueProblem[] {
  return error.issues.slice(0, 20).map((issue) => {
    const path = [prefix, ...issue.path.map(String)].filter(Boolean).join(".") || "value";
    return {
      field: path.slice(0, 80),
      reason: issue.code === "unrecognized_keys" ? "unlisted field" : "invalid value",
      ...(issue.code === "unrecognized_keys" ? { unlisted: true } : {}),
    };
  });
}

/**
 * Splits the `after` map of an edit into its provenance (BR1.1 to BR1.3) and its typed value,
 * and checks both against the shape of `itemType` (BR1.7, BR1.8). Never reads the library.
 */
export function splitAfter(
  itemType: ItemType,
  targetKey: string,
  after: Record<string, unknown>,
): SplitAfter {
  const problems: ValueProblem[] = [];
  const provenanceInput: Record<string, unknown> = {};
  const rest: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(after)) {
    if ((PROVENANCE_FIELDS as readonly string[]).includes(field)) provenanceInput[field] = value;
    else rest[field] = value;
  }
  for (const field of PROVENANCE_FIELDS) {
    if (provenanceInput[field] === undefined) {
      problems.push({ field, reason: "missing", missingProvenance: true });
    }
  }
  let provenance: Provenance | undefined;
  if (problems.length === 0) {
    const parsed = Provenance.safeParse(provenanceInput);
    if (parsed.success) provenance = parsed.data;
    else problems.push(...issuesToProblems(parsed.error));
  }
  const value = checkValue(itemType, targetKey, rest, problems);
  return { ...(provenance ? { provenance } : {}), ...(value ? { value } : {}), problems };
}

function checkValue(
  itemType: ItemType,
  targetKey: string,
  rest: Record<string, unknown>,
  problems: ValueProblem[],
): Record<string, unknown> | undefined {
  const before = problems.length;
  let schema: z.ZodType | undefined;
  let candidate: Record<string, unknown> = rest;
  if (itemType === "check") {
    const declaration = CHECK_DECLARATIONS.find((d) => d.checkId === targetKey);
    if (!declaration) {
      problems.push({ field: "targetKey", reason: "check is not declared" });
      return undefined;
    }
    schema = CheckValue;
    candidate = { name: declaration.name, family: declaration.family, ...rest };
    const thresholds = (rest.thresholds ?? {}) as Record<string, unknown>;
    problems.push(...thresholdProblems(declaration.thresholds, thresholds));
  } else if (itemType === "reference-item") {
    const parts = splitReferenceKey(targetKey);
    if (!parts || !(REFERENCE_LISTS as readonly string[]).includes(parts.list)) {
      problems.push({ field: "targetKey", reason: "unknown list" });
      return undefined;
    }
    if (!ReferenceKey.safeParse(parts.key).success) {
      problems.push({ field: "targetKey", reason: "invalid key" });
      return undefined;
    }
    const outer = ReferenceItemValue.safeParse(rest);
    if (!outer.success) {
      problems.push(...issuesToProblems(outer.error));
      return undefined;
    }
    const inner = referenceValueSchema(parts.list, parts.key);
    if (!inner) {
      problems.push({ field: "targetKey", reason: "unknown analysis setting" });
      return undefined;
    }
    const parsedInner = inner.safeParse(outer.data.value);
    if (!parsedInner.success) problems.push(...issuesToProblems(parsedInner.error, "value"));
    if (LISTS_WITH_UNIT.has(parts.list) && outer.data.unit === undefined) {
      problems.push({ field: "unit", reason: "missing" });
    }
    return problems.length === before
      ? {
          value: parsedInner.success ? parsedInner.data : outer.data.value,
          ...(outer.data.unit ? { unit: outer.data.unit } : {}),
        }
      : undefined;
  } else if (itemType === "catalogue-entry") {
    if (!CatalogueEntryKey.safeParse(targetKey).success) {
      problems.push({ field: "targetKey", reason: "invalid key" });
      return undefined;
    }
    schema = CatalogueValue;
  } else {
    if (targetKey !== "settings") {
      problems.push({ field: "targetKey", reason: "labelling settings use the key settings" });
      return undefined;
    }
    schema = LabellingValue;
  }
  const parsed = schema.safeParse(candidate);
  if (!parsed.success) {
    problems.push(...issuesToProblems(parsed.error));
    return undefined;
  }
  if (itemType === "catalogue-entry") {
    // BR1.7: the entry must parse as a published catalogue entry.
    const published = CatalogueEntryAsRead.safeParse(
      toPublishedEntry(targetKey, parsed.data as CatalogueValue),
    );
    if (!published.success) problems.push(...issuesToProblems(published.error, "entry"));
  }
  return problems.length === before ? (parsed.data as Record<string, unknown>) : undefined;
}

function thresholdProblems(
  declared: readonly {
    key: string;
    type: string;
    min?: number;
    max?: number;
  }[],
  thresholds: Record<string, unknown>,
): ValueProblem[] {
  const problems: ValueProblem[] = [];
  for (const [name, value] of Object.entries(thresholds)) {
    const declaration = declared.find((d) => d.key === name);
    if (!declaration) {
      problems.push({ field: `thresholds.${name}`, reason: "threshold is not declared" });
      continue;
    }
    if (declaration.type === "text") {
      if (typeof value !== "string")
        problems.push({ field: `thresholds.${name}`, reason: "wrong type" });
      continue;
    }
    const whole = declaration.type !== "decimal";
    const okType =
      typeof value === "number" && Number.isFinite(value) && (!whole || Number.isInteger(value));
    const inRange =
      typeof value === "number" &&
      (declaration.min === undefined || value >= declaration.min) &&
      (declaration.max === undefined || value <= declaration.max);
    if (!okType || !inRange) {
      problems.push({ field: `thresholds.${name}`, reason: "outside the declared range" });
    }
  }
  return problems;
}

/** The published form of one stored catalogue value (entities.md stored-to-published mapping). */
export function toPublishedEntry(entryId: string, value: CatalogueValue): Record<string, unknown> {
  const drug =
    value.genericName !== undefined
      ? {
          genericName: value.genericName,
          ...(value.strength !== undefined ? { strength: value.strength } : {}),
          ...(value.dosageForm !== undefined ? { dosageForm: value.dosageForm } : {}),
          ...(value.brand !== undefined ? { brand: value.brand } : {}),
          ...(value.packSize !== undefined ? { packSize: value.packSize } : {}),
          ...(value.ceilingRef !== undefined ? { ceilingKey: value.ceilingRef } : {}),
        }
      : undefined;
  const implant =
    value.deviceKind !== undefined || value.capKey !== undefined
      ? {
          ...(value.deviceKind !== undefined ? { deviceKind: value.deviceKind } : {}),
          ...(value.capKey !== undefined ? { capKey: value.capKey } : {}),
        }
      : undefined;
  return {
    entryId,
    name: value.standardName,
    aliases: value.synonyms,
    hospitalCodes: value.hospitalCodes,
    category: value.category,
    kind: value.kind,
    ...(value.irdaiListRef !== undefined ? { irdaiList: value.irdaiListRef } : {}),
    ...(value.maxPerDay !== undefined ? { maxPerDay: value.maxPerDay } : {}),
    ...(drug ? { drug } : {}),
    ...(implant ? { implant } : {}),
    ...(value.feeType !== undefined ? { feeType: value.feeType } : {}),
    ...(value.profileRestriction !== undefined
      ? { profileRestriction: value.profileRestriction }
      : {}),
  };
}

/** Re-exported so callers validate a calendar day the same way. */
export { calendarDate };
