import "server-only";
import { z } from "zod";
import { CHECK_DECLARATIONS } from "@/contracts/server/declarations/checkDeclarations";
import { calendarDate, ids } from "@/contracts/server/schemas/primitives";
import { CatalogueEntryAsRead } from "@/contracts/server/schemas/snapshotContent";
import { REFERENCE_LISTS } from "@/contracts/server/vocabulary/vocabulary";
import {
  CatalogueEntryKey,
  CatalogueValue,
  LISTS_WITH_UNIT,
  LabellingValue,
  PROVENANCE_FIELDS,
  Provenance,
  ReferenceItemValue,
  ReferenceKey,
  referenceValueSchema,
  splitReferenceKey,
} from "@/contracts/shared/library/values";
import type { ItemType } from "@/units/rules-access/model/common";

// The reference-item, catalogue and labelling value schemas, the provenance fields and the key
// schemas moved to the browser-safe `contracts/shared/library/values.ts` (change note CN-IU6) and are
// re-exported here, so every importer keeps importing them from this file, unchanged.
export {
  REFERENCE_VALUES,
  ReferenceKey,
  CatalogueEntryKey,
  LISTS_WITH_UNIT,
  referenceValueSchema,
  analysisSettingSchema,
  ReferenceItemValue,
  CatalogueValue,
  LabellingValue,
  PROVENANCE_FIELDS,
} from "@/contracts/shared/library/values";

/*
 * The value of each kind of library item, without its provenance (entities.md; BR1.7, BR1.8,
 * BR4.4, BR4.5). Every value is typed data: no field can hold a function, a script or a rule
 * language (BR4.9). A money value is a whole number of paise (BR1.8).
 */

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
