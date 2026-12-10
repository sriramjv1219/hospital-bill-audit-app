import "@/units/findings-report/boundary";
import type { LineId } from "@/contracts/types/ids";
import type { CheckResult } from "@/contracts/types/shapes";
import type { LineIndex } from "@/units/findings-report/build/lineIndex";
import type { Confidence, FindingClass } from "@/units/findings-report/model/stored";
import { classRank } from "@/units/findings-report/build/classing/classing";

/*
 * Money on lines, counted once (BR3.1 to BR3.4). All arithmetic is on whole paise held in safe
 * integers: a case holds at most 20,000 lines, so no sum here leaves the safe range for any bill a
 * hospital can print.
 */

/**
 * A result's shares (BR3.1): its `lineShares` entry per named line, capped at the line's net
 * amount when positive and ₹0 for a credit line. The excess of a capped share joins the
 * unallocated difference (R-11), so `sum(shares) + unallocated = affectedAmount` always holds.
 */
export function sharesOf(
  result: CheckResult,
  lineIds: readonly LineId[],
  index: LineIndex,
): { shares: Map<LineId, number>; unallocated: number } {
  const shares = new Map<LineId, number>();
  if (result.kind === "guidance") {
    for (const id of lineIds) shares.set(id, 0);
    return { shares, unallocated: 0 };
  }
  const given = (result.lineShares ?? {}) as Record<string, number>;
  let shared = 0;
  for (const id of lineIds) {
    const net = Math.max(0, index.line(id)?.netAmount ?? 0);
    const share = Math.min(Math.max(0, given[id] ?? 0), net);
    shares.set(id, share);
    shared += share;
  }
  // Shares never pass the result's amount: a share list that would is cut back in line order.
  let over = shared - result.affectedAmount;
  if (over > 0) {
    for (const id of [...lineIds].reverse()) {
      if (over <= 0) break;
      const cut = Math.min(over, shares.get(id) ?? 0);
      shares.set(id, (shares.get(id) ?? 0) - cut);
      over -= cut;
      shared -= cut;
    }
  }
  return { shares, unallocated: result.affectedAmount - shared };
}

/** The class a finding's money counts under: a low-confidence finding counts as Worth asking. */
export function moneyClass(findingClass: FindingClass, confidence: Confidence): FindingClass {
  return findingClass === "likely-error" && confidence === "low" ? "worth-asking" : findingClass;
}

/** One finding as the reconciliation sees it. */
export interface MoneyFinding {
  readonly findingClass: FindingClass;
  readonly confidence: Confidence;
  readonly shares: ReadonlyMap<LineId, number>;
  readonly unallocated: number;
}

/** The line money of shown findings by class, each line counted once (BR3.3). */
export interface LineMoney {
  readonly byClass: Record<"likely-error" | "worth-asking", number>;
  /** The money counted on each line (its largest share among shown findings). */
  readonly covered: ReadonlyMap<LineId, number>;
  readonly total: number;
}

/**
 * BR3.3: for each line, the shown findings with a share above 0, strongest class first; the
 * class gets `max(0, share - covered)` and `covered = max(covered, share)`. Explained findings
 * add nothing to the flagged classes and cover nothing.
 */
export function reconcileLines(findings: readonly MoneyFinding[]): LineMoney {
  const perLine = new Map<LineId, { cls: "likely-error" | "worth-asking"; share: number }[]>();
  for (const f of findings) {
    const cls = moneyClass(f.findingClass, f.confidence);
    if (cls === "explained") continue;
    for (const [lineId, share] of f.shares) {
      if (share <= 0) continue;
      const list = perLine.get(lineId) ?? [];
      list.push({ cls, share });
      perLine.set(lineId, list);
    }
  }
  const byClass = { "likely-error": 0, "worth-asking": 0 };
  const covered = new Map<LineId, number>();
  let total = 0;
  for (const [lineId, list] of perLine) {
    // Strongest class first; within a class, the larger share first, so the order is fixed.
    list.sort((a, b) => classRank(a.cls) - classRank(b.cls) || b.share - a.share);
    let line = 0;
    for (const { cls, share } of list) {
      byClass[cls] += Math.max(0, share - line);
      line = Math.max(line, share);
    }
    covered.set(lineId, line);
    total += line;
  }
  return { byClass, covered, total };
}

/** The reconciled money potentially affected (BR3.4). */
export function reconciledTotal(likelyErrors: number, worthAsking: number): number {
  return likelyErrors + worthAsking;
}
