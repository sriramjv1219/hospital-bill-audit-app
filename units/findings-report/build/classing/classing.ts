import "@/units/findings-report/boundary";
import type { Confidence, FindingClass } from "@/units/findings-report/model/stored";

/*
 * Class and confidence (BR2.3, BR4.1, BR4.3, BR4.4). The class and confidence come from the check
 * result as one of the Phase 1 values; a merge takes the strongest class and the lowest confidence
 * among the results of that class.
 */

const CLASS_ORDER: readonly FindingClass[] = ["likely-error", "worth-asking", "explained"];
const CONFIDENCE_ORDER: readonly Confidence[] = ["high", "medium", "low"];

/** 0 for the strongest class (likely-error), 2 for explained. */
export function classRank(c: FindingClass): number {
  return CLASS_ORDER.indexOf(c);
}

/** 0 for high confidence, 2 for low. */
export function confidenceRank(c: Confidence): number {
  return CONFIDENCE_ORDER.indexOf(c);
}

/** The class and confidence of a merged finding (BR2.3). */
export function mergedClass(
  results: readonly { findingClass: FindingClass; confidence: Confidence }[],
): { findingClass: FindingClass; confidence: Confidence } {
  const strongest = results.reduce(
    (best, r) => (classRank(r.findingClass) < classRank(best) ? r.findingClass : best),
    results[0].findingClass,
  );
  const lowest = results
    .filter((r) => r.findingClass === strongest)
    .reduce(
      (low, r) => (confidenceRank(r.confidence) > confidenceRank(low) ? r.confidence : low),
      "high" as Confidence,
    );
  return { findingClass: strongest, confidence: lowest };
}

/** A low-confidence finding is shown only in the folded group (BR4.4). */
export function isFolded(confidence: Confidence): boolean {
  return confidence === "low";
}

/** The BR4.1 order: class, larger amount, plain name, then finding ID. */
export function compareFindings(
  a: { findingClass: FindingClass; affectedAmount: number; plainName: string; findingId: string },
  b: { findingClass: FindingClass; affectedAmount: number; plainName: string; findingId: string },
): number {
  return (
    classRank(a.findingClass) - classRank(b.findingClass) ||
    b.affectedAmount - a.affectedAmount ||
    byText(a.plainName, b.plainName) ||
    byText(a.findingId, b.findingId)
  );
}

/** Code-point order, the same on every machine (BR1.7). */
export function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
