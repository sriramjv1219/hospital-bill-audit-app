import "server-only";
import { z } from "zod";
import { fraction } from "@/contracts/server/schemas/primitives";
import {
  CATALOGUE_KINDS,
  CATEGORIES,
  Category,
  DEVICE_KINDS,
  DrugIdentity,
  FEE_TYPES,
  GrievanceStepKey,
} from "@/contracts/server/vocabulary/vocabulary";

/*
 * What a rule snapshot's `catalogue` and `referenceItems` hold (C6 RuleSnapshot; ADR-006). The
 * contracts unit declares them once; rules-access publishes them and bill-analysis reads them
 * (change note CN-13: moved here from bill-analysis with no change of meaning, and `ReferenceItems`
 * gains the optional `grievanceTimelines`).
 */

const key = z.string().min(1).max(64);
const text = z.string().min(1).max(200);

/**
 * The numbers bill-analysis reads from the snapshot (entities.md AnalysisSettings; ADR-006).
 * Starting values are the agreed defaults (Functional Design Q3 to Q5); the optional ones have
 * no production value until rules-access sets one.
 */
export const AnalysisSettings = z.strictObject({
  lowConfidenceNumbers: fraction.default(0.85),
  lowConfidenceText: fraction.default(0.7),
  pageLegibilityMin: fraction.default(0.4),
  calculationTolerancePaise: z.int().min(0).max(1_000_000).default(100),
  priceTolerancePaise: z.int().min(0).max(1_000_000).default(0),
  nearDuplicatePageShare: fraction.default(0.9),
  dayConvention: z.enum(["calendar-days-inclusive"]).default("calendar-days-inclusive"),
  maxConsultantVisitsPerDay: z.int().min(1).max(100).optional(),
  repeatInvestigationWindowDays: z.int().min(1).max(365).optional(),
  gstOnCeilingPrices: z.record(z.string().min(1).max(64), z.number().min(0).max(1)).optional(),
});
/** The analysis settings. */
export type AnalysisSettings = z.output<typeof AnalysisSettings>;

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
  kind: z.enum(CATALOGUE_KINDS),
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

/** One grievance step and its deadline in days (CN-13; findings-report confirms the shape). */
export const GrievanceTimeline = z.strictObject({
  /** One of the six ladder step keys (change note CN-21; findings-report R-26). */
  step: GrievanceStepKey,
  days: z.int().min(1).max(365),
});
/** A grievance timeline. */
export type GrievanceTimeline = z.output<typeof GrievanceTimeline>;

/**
 * One known procedure or diagnosis term (change note CN-31; feedback-insights BR5.14): its key, its
 * standard name and the synonyms it is also written as. In the library each item also carries the
 * usual provenance (rules-access ReferenceItem); the snapshot holds the term only.
 */
export const ClinicalTerm = z.strictObject({
  key,
  name: text,
  synonyms: z.array(text).max(100),
});
/** A known procedure or diagnosis term. */
export type ClinicalTerm = z.output<typeof ClinicalTerm>;

/** The reference lists (bill-analysis functional-spec.md section 16, needs from rules-access). */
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
  /** CN-13: the grievance timelines `grievanceTimelines` returns, in step order. */
  grievanceTimelines: z.array(GrievanceTimeline).max(100).optional(),
  /** CN-31: the known procedure terms (`procedure-term`); may be empty or absent at launch. */
  procedureTerms: z.array(ClinicalTerm).max(20_000).optional(),
  /** CN-31: the known diagnosis terms (`diagnosis-term`); may be empty or absent at launch. */
  diagnosisTerms: z.array(ClinicalTerm).max(20_000).optional(),
});
/** The reference lists. */
export type ReferenceItems = z.output<typeof ReferenceItems>;
