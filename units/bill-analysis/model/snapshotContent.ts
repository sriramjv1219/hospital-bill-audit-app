import "server-only";
import { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  CATEGORIES,
  Category,
  DEVICE_KINDS,
  DrugIdentity,
  FEE_TYPES,
} from "@/units/bill-analysis/model/billModel";
import { AnalysisSettings } from "@/units/bill-analysis/model/settings";

/*
 * What bill-analysis reads from a rule snapshot (C6 RuleSnapshot; ADR-006; entities.md
 * CatalogueEntryAsRead and AnalysisSettings). The snapshot's `catalogue` and `referenceItems` are
 * free-form maps in the contracts unit; rules-access (U9) publishes them in the shapes below.
 * Until U9 is built, the fixture snapshot in `fixtures/snapshot.ts` holds synthetic values.
 */

const key = z.string().min(1).max(64);
const text = z.string().min(1).max(200);

/** One catalogue entry as bill-analysis reads it (entities.md CatalogueEntryAsRead). */
export const CatalogueEntryAsRead = z.strictObject({
  entryId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9._-]+$/),
  name: text,
  aliases: z.array(text).max(100),
  /** Item codes seen on bills, each with the hospital it was seen at. */
  hospitalCodes: z.array(z.strictObject({ hospital: text, code: key })).max(200),
  category: Category,
  kind: z.enum([
    "drug",
    "consumable",
    "implant",
    "fee",
    "room",
    "service",
    "investigation",
    "administrative",
    "other",
  ]),
  /** IRDAI list; an entry on List I is never used for mapping (BR4.8). */
  irdaiList: z.enum(["I", "II", "III", "IV"]).optional(),
  maxPerDay: z.int().min(1).max(100).optional(),
  drug: DrugIdentity.optional(),
  implant: z
    .strictObject({ deviceKind: z.enum(DEVICE_KINDS).optional(), capKey: key.optional() })
    .optional(),
  feeType: z.enum(FEE_TYPES).optional(),
  profileRestriction: z.record(key, text).optional(),
});
/** A catalogue entry. */
export type CatalogueEntryAsRead = z.output<typeof CatalogueEntryAsRead>;

/** A keyword rule: words or section headings that put a line in one category (BR4.3 step 3). */
export const KeywordRule = z.strictObject({
  category: Category,
  keywords: z.array(text).max(200),
  sectionHeadings: z.array(text).max(100),
});
/** A keyword rule. */
export type KeywordRule = z.output<typeof KeywordRule>;

/** The catalogue part of a snapshot. */
export const CatalogueContent = z.strictObject({
  schemaVersion: z.literal(1),
  entries: z.array(CatalogueEntryAsRead).max(100_000),
  /** Abbreviation to expansion, for example `inj` to `injection` (BR4.4). */
  abbreviations: z.record(z.string().min(1).max(32), text),
  keywordRules: z.array(KeywordRule).max(1000),
});
/** The catalogue part. */
export type CatalogueContent = z.output<typeof CatalogueContent>;

/** The reference lists (functional-spec.md section 16, needs from rules-access). */
export const ReferenceItems = z.strictObject({
  schemaVersion: z.literal(1),
  analysisSettings: AnalysisSettings,
  categories: z.array(Category).length(CATEGORIES.length),
  nppaCeilings: z.record(key, z.strictObject({ ceilingPaisePerUnit: z.int().min(0), unit: key })),
  deviceCaps: z.record(key, z.strictObject({ capPaise: z.int().min(0) })),
  gstRates: z.record(key, z.number().min(0).max(1)),
  irdaiLists: z.strictObject({
    II: z.array(text).max(1000),
    III: z.array(text).max(1000),
    IV: z.array(text).max(1000),
  }),
  itemProfileRestrictions: z.record(
    key,
    z.strictObject({
      genders: z.array(z.enum(["female", "male", "other"])).optional(),
      ageBands: z.array(z.string().regex(/^\d{1,3}-\d{1,3}$/)).optional(),
    }),
  ),
  typicalConsumableQuantities: z.record(
    key,
    z.strictObject({ maxPerDay: z.number().min(0).max(100_000) }),
  ),
});
/** The reference lists. */
export type ReferenceItems = z.output<typeof ReferenceItems>;

/** What the bill model and the checks read from one snapshot. */
export interface SnapshotContent {
  readonly catalogue: CatalogueContent;
  /** Absent when the snapshot publishes no reference lists (checks needing them could not run). */
  readonly referenceItems?: ReferenceItems;
  readonly settings: AnalysisSettings;
}

const EMPTY_CATALOGUE: CatalogueContent = Object.freeze({
  schemaVersion: 1,
  entries: [],
  abbreviations: {},
  keywordRules: [],
}) as CatalogueContent;

const isEmpty = (value: Record<string, unknown>) => Object.keys(value).length === 0;

/**
 * Reads the catalogue, the reference lists and the analysis settings from a snapshot. An empty
 * map means "not published": an empty catalogue (every line unmatched) and the starting settings
 * of entities.md. A published part that does not match its shape is refused with
 * `VALIDATION_FAILED`, so no rule is ever guessed from a malformed snapshot.
 */
export function readSnapshotContent(snapshot: RuleSnapshot): Result<SnapshotContent> {
  let catalogue = EMPTY_CATALOGUE;
  if (!isEmpty(snapshot.catalogue)) {
    const parsed = CatalogueContent.safeParse(snapshot.catalogue);
    if (!parsed.success) return fail("VALIDATION_FAILED", "snapshot catalogue is not readable");
    catalogue = parsed.data;
  }
  if (isEmpty(snapshot.referenceItems)) {
    return ok({ catalogue, settings: AnalysisSettings.parse({}) });
  }
  const parsed = ReferenceItems.safeParse(snapshot.referenceItems);
  if (!parsed.success)
    return fail("VALIDATION_FAILED", "snapshot reference items are not readable");
  return ok({ catalogue, referenceItems: parsed.data, settings: parsed.data.analysisSettings });
}
