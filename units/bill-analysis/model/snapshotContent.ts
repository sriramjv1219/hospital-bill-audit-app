import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  AnalysisSettings,
  CatalogueContent,
  CatalogueEntryAsRead,
  KeywordRule,
  ReferenceItems,
} from "@/contracts/server/schemas/snapshotContent";

/*
 * What bill-analysis reads from a rule snapshot (C6 RuleSnapshot; ADR-006; entities.md
 * CatalogueEntryAsRead and AnalysisSettings). The shapes of the snapshot's `catalogue` and
 * `referenceItems` moved to the contracts unit with no change of meaning (change note CN-13);
 * rules-access (U9) publishes them and this unit reads them, so both parse the same shapes.
 */
export { CatalogueContent, CatalogueEntryAsRead, KeywordRule, ReferenceItems };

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
