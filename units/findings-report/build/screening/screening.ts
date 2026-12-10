import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import type { LineId } from "@/contracts/types/ids";
import type { CheckOutcome, ReportBillDetailsInput, RuleSnapshot } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { CATEGORIES, type Category } from "@/contracts/server/vocabulary/vocabulary";
import { LineIndex } from "@/units/findings-report/build/lineIndex";
import {
  REFERENCE_REQUIRED_CHECKS,
  TOTALS_CHECKS,
  defaultReferenceSource,
} from "@/units/findings-report/build/routing/checkTraits";
import { defaultCategoryOf } from "@/units/findings-report/build/screening/defaultCategories";
import type { GroupedFinding } from "@/units/findings-report/build/types";
import type { StoredReference, WithheldReason } from "@/units/findings-report/model/stored";

/*
 * The wording-free screening steps shared by the findings build and the FindingClassifier (code
 * review R-05): the input check (BR1.4), the withholding checks that need no wording (BR1.2, BR1.3,
 * R-25) and the category (BR2.6). Both paths call these functions, so the accuracy runner scores
 * exactly the findings the report would keep before wording. Checks that need the wording (a
 * missing fact, a guard refusal) stay in the build, because the classifier has no wording (CN-22).
 * This folder is listed in the check-logic digest (NFR16.1), because it shapes what is scored.
 */

/** BR1.4: the run, the snapshot, the outcomes and the bill details belong together. */
export function validateBuildInput(input: {
  readonly run: { readonly ruleLibraryVersion: string };
  readonly snapshot: RuleSnapshot;
  readonly details: ReportBillDetailsInput;
  readonly outcomes: readonly CheckOutcome[];
}): Result<LineIndex> {
  if (input.run.ruleLibraryVersion !== input.snapshot.ruleLibraryVersion) {
    return fail("VALIDATION_FAILED", "the run's rule version is not the snapshot's");
  }
  const ids = new Set(input.details.lines.map((l) => l.lineId));
  if (ids.size !== input.details.lines.length) {
    return fail("VALIDATION_FAILED", "a line appears twice in the bill details");
  }
  const docs = new Set(input.details.billDocuments.map((d) => d.billDocumentId));
  if (input.details.lines.some((l) => !docs.has(l.billDocumentId))) {
    return fail("VALIDATION_FAILED", "a line names a bill not in the bill details");
  }
  for (const outcome of input.outcomes) {
    for (const result of outcome.results ?? []) {
      if (result.lineRefs.some((r) => !ids.has(r.lineId))) {
        return fail("VALIDATION_FAILED", "an outcome names a line not in the bill details");
      }
      for (const lineId of Object.keys(result.lineShares ?? {})) {
        if (!ids.has(lineId as LineId)) {
          return fail("VALIDATION_FAILED", "a line share names a line not in the bill details");
        }
      }
    }
  }
  return ok(new LineIndex(input.details));
}

/**
 * The category carrying most of the finding's money, ties to Category order (BR2.6). A finding with
 * no priced line takes its check's default category from the rules table (Step 29, founder
 * decision 1), so a wording-only profile edit never changes a category.
 */
export function categoryOf(f: GroupedFinding, index: LineIndex): Category {
  const fallback = defaultCategoryOf(f.checkId) ?? "Other";
  if (f.lineIds.length === 0) return fallback;
  const money = new Map<Category, number>();
  for (const id of f.lineIds) {
    const line = index.line(id);
    if (line) money.set(line.category, (money.get(line.category) ?? 0) + (f.shares.get(id) ?? 0));
  }
  let best: Category | undefined;
  for (const c of CATEGORIES) {
    if (!money.has(c)) continue;
    if (best === undefined || money.get(c)! > money.get(best)!) best = c;
  }
  return best ?? fallback;
}

/** The finding's references (BR1.2): its results' lists, else its check's default source. */
export function referencesOf(f: GroupedFinding): StoredReference[] | undefined {
  if (f.references.length > 0) {
    return f.references.slice(0, 10).map((r) => ({
      source: r.list,
      version: r.version,
      ...(r.value !== undefined ? { value: r.value } : {}),
    }));
  }
  if (REFERENCE_REQUIRED_CHECKS.has(f.checkId)) return undefined;
  return [{ source: defaultReferenceSource(f.checkId), version: "as-printed" }];
}

/** Why a finding is withheld before its wording: the reason and the one field name logged. */
export interface Refusal {
  readonly reason: WithheldReason;
  readonly fieldName: string;
}

/** A finding that passed the wording-free checks, with what they worked out. */
export interface Screened {
  readonly references: StoredReference[];
  readonly category: Category;
}

/**
 * The withholding checks that need no wording, in the build's order (BR1.2, BR1.3, R-25): a check
 * with no profile; a charge with no line shares (totals checks excepted); no line and no document;
 * no reference where the check needs one; an amount that is not its shares plus its unallocated
 * difference. A finding that passes gets its references and its category. `hasProfile` says whether
 * the caller knows the check (the build passes whether it has wording for it; the classifier passes
 * whether the rules table lists it), so the classifier never reads the wording profiles.
 */
export function screenFinding(
  f: GroupedFinding,
  index: LineIndex,
  hasProfile: boolean,
): { readonly refusal: Refusal } | Screened {
  if (!hasProfile) return { refusal: { reason: "missing-profile", fieldName: "profile" } };
  const charge = f.kind === "finding" && f.lineIds.length > 0;
  if (charge && !f.hasLineShares && !TOTALS_CHECKS.has(f.checkId)) {
    return { refusal: { reason: "missing-line-shares", fieldName: "lineShares" } };
  }
  if (f.lineIds.length === 0 && f.documentRefs.length === 0) {
    return { refusal: { reason: "missing-field", fieldName: "evidence" } };
  }
  const references = referencesOf(f);
  if (!references) return { refusal: { reason: "missing-field", fieldName: "reference" } };
  const shared = [...f.shares.values()].reduce((s, v) => s + v, 0);
  if (shared + f.unallocated !== f.affectedAmount || f.unallocated < 0) {
    return { refusal: { reason: "missing-field", fieldName: "affectedAmount" } };
  }
  return { references, category: categoryOf(f, index) };
}
