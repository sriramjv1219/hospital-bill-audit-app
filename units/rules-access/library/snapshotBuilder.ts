import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { RuleSnapshot as RuleSnapshotSchema } from "@/contracts/server/schemas/shapes";
import {
  AnalysisSettings,
  CatalogueContent,
  ReferenceItems,
  type ClinicalTerm,
  type GrievanceTimeline,
  type KeywordRule,
} from "@/contracts/server/schemas/snapshotContent";
import { CATEGORIES, type GrievanceStepKey } from "@/contracts/server/vocabulary/vocabulary";
import { splitReferenceKey } from "@/units/rules-access/model/common";
import type { StoredRevision } from "@/units/rules-access/model/library";
import {
  toPublishedEntry,
  type CatalogueValue,
  type CheckValue,
  type LabellingValue,
} from "@/units/rules-access/model/values";
import { formatLabel } from "@/units/rules-access/library/time";
import { pickInForce } from "@/units/rules-access/library/inForce";

type Dict<T> = Record<string, T>;
const fromEntries = <T>(entries: [string, T][]): Dict<T> => Object.fromEntries(entries) as Dict<T>;

/** The content a snapshot publishes besides checks and labelling settings (BR5.4). */
export interface PublishedContent {
  readonly catalogue: CatalogueContent;
  readonly referenceItems: ReferenceItems;
}

/** One published clinical term: its item key, standard name and synonyms (CN-31). */
function clinicalTerm(key: string, value: Record<string, unknown>): ClinicalTerm {
  return { key, name: value.name as string, synonyms: [...(value.synonyms as string[])] };
}

/**
 * Groups the reference items and the catalogue in force into the shapes bill-analysis reads, by the
 * stored-to-published mapping of entities.md, and checks them against the shared reading shapes
 * (BR5.4, BR5.11). Rows come in key order from {@link pickInForce}, so every list is in key order
 * and the same rows always give the same content (BR5.3).
 */
export function buildContent(inForce: readonly StoredRevision[]): Result<PublishedContent> {
  const settings: [string, unknown][] = [];
  const nppa: [string, unknown][] = [];
  const caps: [string, unknown][] = [];
  const gst: [string, unknown][] = [];
  const profiles: [string, unknown][] = [];
  const typical: [string, unknown][] = [];
  const abbreviations: [string, unknown][] = [];
  const irdai: Record<"II" | "III" | "IV", string[]> = { II: [], III: [], IV: [] };
  const timelines: GrievanceTimeline[] = [];
  const keywordRules: KeywordRule[] = [];
  // CN-31: the known procedure and diagnosis terms bill-analysis matches the consented extract with.
  const procedureTerms: ClinicalTerm[] = [];
  const diagnosisTerms: ClinicalTerm[] = [];
  const entries: Record<string, unknown>[] = [];

  for (const row of inForce) {
    if (row.itemType === "catalogue-entry") {
      entries.push(toPublishedEntry(row.itemKey, row.value as unknown as CatalogueValue));
      continue;
    }
    if (row.itemType !== "reference-item") continue;
    const parts = splitReferenceKey(row.itemKey);
    if (!parts) continue;
    const value = row.value.value as Record<string, unknown>;
    const unit = row.value.unit as string | undefined;
    switch (parts.list) {
      case "nppa-ceiling":
        nppa.push([parts.key, { ceilingPaisePerUnit: value.ceilingPaisePerUnit, unit }]);
        break;
      case "nppa-device-cap":
        caps.push([parts.key, { capPaise: value.capPaise }]);
        break;
      case "gst-rate":
        gst.push([parts.key, value.rate]);
        break;
      case "irdai-list-ii":
        irdai.II.push(value.name as string);
        break;
      case "irdai-list-iii":
        irdai.III.push(value.name as string);
        break;
      case "irdai-list-iv":
        irdai.IV.push(value.name as string);
        break;
      case "grievance-timeline":
        // The snapshot schema refuses a step outside the six keys (R-26).
        timelines.push({ step: value.step as GrievanceStepKey, days: value.days as number });
        break;
      case "item-profile-restriction":
        profiles.push([parts.key, value]);
        break;
      case "typical-consumable-quantity":
        typical.push([parts.key, value]);
        break;
      case "abbreviation":
        abbreviations.push([parts.key, value.expansion]);
        break;
      case "keyword-rule":
        keywordRules.push(value as unknown as KeywordRule);
        break;
      case "analysis-setting":
        settings.push([parts.key, value.value]);
        break;
      case "procedure-term":
        procedureTerms.push(clinicalTerm(parts.key, value));
        break;
      case "diagnosis-term":
        diagnosisTerms.push(clinicalTerm(parts.key, value));
        break;
    }
  }

  // The price checks read the GST on a ceiling or cap from the analysis settings, by the ceiling or
  // cap key (bill-analysis prices.ts); so a `gst-rate` item whose key names a ceiling or a device cap
  // is also published there. Every `gst-rate` item stays in `gstRates` as the mapping says.
  const priced = new Set([...nppa, ...caps].map(([key]) => key));
  const gstOnCeilingPrices = gst.filter(([key]) => priced.has(key));
  const referenceItems = ReferenceItems.safeParse({
    schemaVersion: 1,
    analysisSettings: AnalysisSettings.parse({
      ...fromEntries(settings),
      ...(gstOnCeilingPrices.length > 0
        ? { gstOnCeilingPrices: fromEntries(gstOnCeilingPrices) }
        : {}),
    }),
    categories: [...CATEGORIES],
    nppaCeilings: fromEntries(nppa),
    deviceCaps: fromEntries(caps),
    gstRates: fromEntries(gst),
    irdaiLists: irdai,
    itemProfileRestrictions: fromEntries(profiles),
    typicalConsumableQuantities: fromEntries(typical),
    ...(timelines.length > 0 ? { grievanceTimelines: timelines } : {}),
    // Either list may be empty at launch, and is then left out (CN-31).
    ...(procedureTerms.length > 0 ? { procedureTerms } : {}),
    ...(diagnosisTerms.length > 0 ? { diagnosisTerms } : {}),
  });
  if (!referenceItems.success)
    return fail("VALIDATION_FAILED", "the reference lists do not match the shared reading shapes");
  const catalogue = CatalogueContent.safeParse({
    schemaVersion: 1,
    entries,
    abbreviations: fromEntries(abbreviations),
    keywordRules,
  });
  if (!catalogue.success)
    return fail("VALIDATION_FAILED", "the catalogue does not match the shared reading shapes");
  return ok({ catalogue: catalogue.data, referenceItems: referenceItems.data });
}

/** The snapshot list names a stored list name feeds (the three IRDAI lists share one). */
function snapshotListName(storedList: string): string | undefined {
  if (storedList.startsWith("irdai-list-")) return "irdai-lists";
  if (storedList === "checks" || storedList === "labelling") return undefined;
  return storedList;
}

/** `referenceDataVersions`: the library version at which each list last changed, up to the pinned one (BR5.4). */
export function referenceDataVersions(
  listVersions: Readonly<Record<string, number>>,
): Dict<string> {
  const merged = new Map<string, number>();
  for (const [stored, version] of Object.entries(listVersions)) {
    const name = snapshotListName(stored);
    if (name !== undefined) merged.set(name, Math.max(merged.get(name) ?? 0, version));
  }
  return fromEntries(
    [...merged.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, String(v)]),
  );
}

/** What building a snapshot needs. */
export interface BuildInput {
  readonly number: number;
  readonly day: string;
  /** Candidate revisions (published up to `number`, effective on or before `day`). */
  readonly rows: readonly StoredRevision[];
  readonly listVersions: Readonly<Record<string, number>>;
}

/**
 * Builds the snapshot for a label from stored rows only (BR5.3 to BR5.4): it reads no clock, no
 * live check declaration and no code constant beyond the schema version. A library with no
 * labelling settings in force is `NOT_FOUND` (BR5.4).
 */
export function buildSnapshot(input: BuildInput): Result<RuleSnapshot> {
  const inForce = pickInForce(input.rows);
  const content = buildContent(inForce);
  if (!content.ok) return content;
  const labelling = inForce.find((r) => r.itemType === "labelling-settings");
  if (!labelling) return fail("NOT_FOUND", "labelling settings not set");
  const settings = labelling.value as unknown as LabellingValue;
  const checks = inForce
    .filter((r) => r.itemType === "check")
    .map((r) => {
      const value = r.value as unknown as CheckValue;
      return { checkId: r.itemKey, state: value.state, thresholds: value.thresholds };
    });
  const parsed = RuleSnapshotSchema.safeParse({
    schemaVersion: 1,
    ruleLibraryVersion: formatLabel(input.number, input.day),
    referenceDataVersions: referenceDataVersions(input.listVersions),
    checks,
    referenceItems: content.value.referenceItems,
    catalogue: content.value.catalogue,
    labellingSettings: {
      complexCategories: settings.complexCategories,
      medicalNecessityIsComplex: settings.medicalNecessityIsComplex,
      ...(settings.complexValueThreshold !== undefined
        ? { complexValueThreshold: settings.complexValueThreshold }
        : {}),
    },
  });
  if (!parsed.success) return fail("VALIDATION_FAILED", "the snapshot does not match its shape");
  return ok(parsed.data);
}
