import "server-only";
import type {
  Category,
  DrugIdentity,
  FeeType,
  ImplantDetails,
  ImplantEvidence,
} from "@/units/bill-analysis/model/billModel";
import type {
  CatalogueContent,
  CatalogueEntryAsRead,
} from "@/units/bill-analysis/model/snapshotContent";
import {
  abbreviationMap,
  containsPhrase,
  normaliseText,
  type Abbreviations,
} from "@/units/bill-analysis/parse/normalise";

/*
 * W2 step 7: standard descriptions and categories (BR4.3 to BR4.10). Matching is deterministic,
 * in the fixed order hospital code, name, keyword, unmatched, with no AI after reading (Q2 A).
 * The catalogue is turned into lookup maps once per run (security-design.md section 9), so
 * matching each line is a constant-time lookup.
 */

/** The catalogue as lookup maps. */
export interface CatalogueIndex {
  readonly abbreviations: Abbreviations;
  /** `hospital|CODE` to entries. */
  readonly byCode: ReadonlyMap<string, readonly CatalogueEntryAsRead[]>;
  /** Normalised name or alias to entries. */
  readonly byName: ReadonlyMap<string, readonly CatalogueEntryAsRead[]>;
  readonly keywordRules: readonly {
    readonly category: Category;
    readonly keywords: readonly string[];
    readonly sectionHeadings: readonly string[];
  }[];
  readonly entries: ReadonlyMap<string, CatalogueEntryAsRead>;
}

const codeKey = (hospital: string, code: string, abbreviations: Abbreviations) =>
  `${normaliseText(hospital, abbreviations)}|${code.normalize("NFKC").trim().toUpperCase()}`;

function addTo(map: Map<string, CatalogueEntryAsRead[]>, key: string, entry: CatalogueEntryAsRead) {
  if (key.length === 0) return;
  const list = map.get(key) ?? [];
  if (!list.some((e) => e.entryId === entry.entryId)) list.push(entry);
  map.set(key, list);
}

/** Builds the lookup maps from the snapshot's catalogue, once per run. */
export function indexCatalogue(catalogue: CatalogueContent): CatalogueIndex {
  const abbreviations = abbreviationMap(catalogue.abbreviations);
  const byCode = new Map<string, CatalogueEntryAsRead[]>();
  const byName = new Map<string, CatalogueEntryAsRead[]>();
  const entries = new Map<string, CatalogueEntryAsRead>();
  for (const entry of catalogue.entries) {
    entries.set(entry.entryId, entry);
    for (const { hospital, code } of entry.hospitalCodes) {
      addTo(byCode, codeKey(hospital, code, abbreviations), entry);
    }
    for (const name of [entry.name, ...entry.aliases]) {
      addTo(byName, normaliseText(name, abbreviations), entry);
    }
  }
  return {
    abbreviations,
    byCode,
    byName,
    entries,
    keywordRules: catalogue.keywordRules.map((rule) => ({
      category: rule.category,
      keywords: rule.keywords.map((k) => normaliseText(k, abbreviations)),
      sectionHeadings: rule.sectionHeadings.map((h) => normaliseText(h, abbreviations)),
    })),
  };
}

/** Lookup maps over an empty catalogue: every line is matched by nothing. */
export const EMPTY_INDEX: CatalogueIndex = indexCatalogue({
  schemaVersion: 1,
  entries: [],
  abbreviations: {},
  keywordRules: [],
});

/** How a line matched. */
export interface Match {
  readonly entry?: CatalogueEntryAsRead;
  readonly matchStatus: "code" | "name" | "keyword" | "unmatched";
  readonly category: Category;
}

/** A tie at one step: no entry; the shared category if every candidate shares one (BR4.5). */
function tie(candidates: readonly CatalogueEntryAsRead[]): Match {
  const categories = new Set(candidates.map((c) => c.category));
  return {
    matchStatus: "unmatched",
    category: categories.size === 1 ? [...categories][0] : "Other",
  };
}

/** What a line is matched on. */
export interface MatchInput {
  readonly description: string;
  readonly hospitalCode?: string;
  /** The hospital named on the line's bill, for its item codes. */
  readonly hospital?: string;
  readonly section?: string;
}

/**
 * Matches one line (BR4.3 to BR4.6): 1) the hospital's item code for this hospital, 2) the
 * normalised description against the catalogue's names and known spellings, 3) keyword rules and
 * section headings that give exactly one category, 4) Other with no entry. Two entries matching
 * at one step give no entry (BR4.5).
 */
export function matchLine(index: CatalogueIndex, input: MatchInput): Match {
  if (input.hospitalCode && input.hospital) {
    const byCode = index.byCode.get(
      codeKey(input.hospital, input.hospitalCode, index.abbreviations),
    );
    if (byCode?.length === 1)
      return { entry: byCode[0], matchStatus: "code", category: byCode[0].category };
    if (byCode && byCode.length > 1) return tie(byCode);
  }
  const description = normaliseText(input.description, index.abbreviations);
  const byName = index.byName.get(description);
  if (byName?.length === 1)
    return { entry: byName[0], matchStatus: "name", category: byName[0].category };
  if (byName && byName.length > 1) return tie(byName);
  const section = input.section ? normaliseText(input.section, index.abbreviations) : "";
  const categories = new Set<Category>();
  for (const rule of index.keywordRules) {
    if (
      rule.keywords.some((k) => containsPhrase(description, k)) ||
      rule.sectionHeadings.some((h) => containsPhrase(section, h))
    ) {
      categories.add(rule.category);
    }
  }
  if (categories.size === 1) return { matchStatus: "keyword", category: [...categories][0] };
  return { matchStatus: "unmatched", category: "Other" };
}

/** IRDAI list II, III or IV and its inclusion tag; List I is never mapped (BR4.8). */
export function irdaiMapping(
  entry: CatalogueEntryAsRead | undefined,
):
  { irdaiList: "II" | "III" | "IV"; inclusionTag: "room" | "procedure" | "treatment" } | undefined {
  if (!entry || entry.kind !== "consumable") return undefined;
  if (entry.irdaiList === "II") return { irdaiList: "II", inclusionTag: "room" };
  if (entry.irdaiList === "III") return { irdaiList: "III", inclusionTag: "procedure" };
  if (entry.irdaiList === "IV") return { irdaiList: "IV", inclusionTag: "treatment" };
  return undefined;
}

/** A pack size printed on a line ("strip of 10", "10's", "pack of 15"), which overrides the entry's (BR4.7). */
export function printedPackSize(description: string): number | undefined {
  const match =
    /\b(?:strip|pack|box|bottle)\s+of\s+(\d{1,5})\b/i.exec(description) ??
    /\b(\d{1,5})\s*['’]s\b/i.exec(description) ??
    /\b(\d{1,5})\s*(?:tabs?|tablets|caps?|capsules)\s*\/\s*strip\b/i.exec(description);
  const size = match ? Number(match[1]) : undefined;
  return size !== undefined && size > 0 ? size : undefined;
}

/** A drug line's identity: the entry's, with a printed pack size taking precedence (BR4.7). */
export function drugIdentityOf(
  entry: CatalogueEntryAsRead | undefined,
  description: string,
): DrugIdentity | undefined {
  if (!entry || entry.kind !== "drug" || !entry.drug) return undefined;
  const printed = printedPackSize(description);
  return { ...entry.drug, ...(printed !== undefined ? { packSize: printed } : {}) };
}

/**
 * An implant line's details, only as printed on the line or on its implant invoice or sticker
 * (BR4.9): never invented. The device kind and cap key come from the entry.
 */
export function implantDetailsOf(
  entry: CatalogueEntryAsRead | undefined,
  category: Category,
  printed: { make?: string; model?: string; batch?: string },
  evidence: readonly ImplantEvidence[],
  implantLineCount: number,
): ImplantDetails | undefined {
  const isImplant = entry?.kind === "implant" || category === "Implants & Devices";
  if (!isImplant) return undefined;
  let fromEvidence: ImplantEvidence | undefined;
  if (printed.model) {
    const model = normaliseText(printed.model);
    fromEvidence = evidence.find((e) => e.model?.value && normaliseText(e.model.value) === model);
  } else if (evidence.length === 1 && implantLineCount === 1) {
    fromEvidence = evidence[0];
  }
  const make = printed.make ?? fromEvidence?.make?.value;
  const model = printed.model ?? fromEvidence?.model?.value;
  const batch = printed.batch ?? fromEvidence?.batch?.value;
  const deviceKind = entry?.implant?.deviceKind;
  const capKey = entry?.implant?.capKey;
  return {
    ...(deviceKind ? { deviceKind } : {}),
    ...(make ? { make: make.slice(0, 200) } : {}),
    ...(model ? { model: model.slice(0, 200) } : {}),
    ...(batch ? { batch: batch.slice(0, 200) } : {}),
    ...(capKey ? { capKey } : {}),
  };
}

const FEE_CATEGORIES: ReadonlySet<Category> = new Set([
  "Professional Fees",
  "Anaesthesia",
  "OT & Procedure",
]);

/** The fee type of a professional-fee line, from the entry or keyword rules (BR4.10). */
export function feeTypeOf(
  entry: CatalogueEntryAsRead | undefined,
  category: Category,
  description: string,
): FeeType | undefined {
  if (entry?.feeType) return entry.feeType;
  const isFee = entry?.kind === "fee" || FEE_CATEGORIES.has(category);
  if (!isFee) return undefined;
  const text = normaliseText(description);
  if (category === "OT & Procedure" && !/\b(fee|fees|charges? of dr|dr)\b/.test(text)) {
    return undefined; // theatre and procedure charges are not a professional's fee
  }
  if (/\bassistant surgeon\b|\basst surgeon\b/.test(text)) return "assistant-surgeon";
  if (/\bsurgeon\b|\bsurgery fee\b/.test(text)) return "surgeon";
  if (/\banaesthe|\banesthe/.test(text) || category === "Anaesthesia") return "anaesthetist";
  if (/\breferral\b|\bspecialist\b/.test(text)) return "specialist-referral";
  if (/\bvisit\b|\bconsultation\b|\bconsultant\b/.test(text)) return "consultant-visit";
  return "other-fee";
}

const ROOM_WORDS = [
  "general ward",
  "twin sharing",
  "semi private",
  "private",
  "deluxe",
  "suite",
  "icu",
  "iccu",
  "hdu",
  "nicu",
  "picu",
  "isolation",
];

/** The room category of a room or ICU line, from its description or section (RM-02). */
export function roomCategoryOf(
  category: Category,
  description: string,
  section: string | undefined,
): string | undefined {
  if (category !== "Room & Boarding" && category !== "ICU/HDU") return undefined;
  const text = normaliseText(description);
  const named = ROOM_WORDS.find((word) => containsPhrase(text, word));
  if (named) return named;
  const sectionText = section ? normaliseText(section) : "";
  return ROOM_WORDS.find((word) => containsPhrase(sectionText, word));
}
