import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import type { LineId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import type { LineIndex } from "@/units/findings-report/build/lineIndex";
import {
  moneyClass,
  reconcileLines,
  type MoneyFinding,
} from "@/units/findings-report/build/money/money";
import { classRank } from "@/units/findings-report/build/classing/classing";
import type {
  StoredBreakdown,
  StoredEvidence,
  StoredFinding,
  WithheldFinding,
  WithheldShare,
} from "@/units/findings-report/model/stored";

/*
 * The Bill Breakdown (BR5.1 to BR5.7; R-25, R-27), on whole paise with exact sums. Likely errors
 * and Worth asking are the reconciled line money plus the totals differences, a low-confidence
 * finding counting as Worth asking; Could not be assessed is the unread money plus the withheld
 * money; Explained is the rest of the read lines and the unexplained gap. When the bill total
 * was read the four parts add up to it exactly; when it was not, there are three parts (BR5.7).
 * Line money counts only on bills in the case total, the same bills as the read lines (BR5.3;
 * review R-03). Any failed assertion other than the credit shortfall is INTERNAL.
 */

/** The shown findings' money, from their stored form. */
export function moneyFindings(
  findings: readonly StoredFinding[],
  evidence: readonly StoredEvidence[],
): MoneyFinding[] {
  const byFinding = new Map<string, Map<LineId, number>>();
  for (const e of evidence) {
    const map = byFinding.get(e.findingId) ?? new Map<LineId, number>();
    map.set(e.lineId, e.share);
    byFinding.set(e.findingId, map);
  }
  return findings
    .filter((f) => f.kind === "finding")
    .map((f) => ({
      findingClass: f.findingClass,
      confidence: f.confidence,
      shares: byFinding.get(f.findingId) ?? new Map(),
      unallocated: f.unallocatedDifference,
    }));
}

/**
 * The money of the withheld findings not already counted for a shown finding, line by line as
 * BR3.3 counts it (BR5.2). A withheld finding with no shares but with lines spreads its amount over
 * them in order, each line up to its own net amount (R-25); the part on no line, and a withheld
 * totals finding, is its unallocated money.
 */
function withheldMoney(
  withheld: readonly WithheldFinding[],
  shares: readonly WithheldShare[],
  covered: ReadonlyMap<LineId, number>,
  index: LineIndex,
): { onLines: number; unallocated: number } {
  const perLine = new Map<LineId, number>();
  const sharesByGroup = new Map<string, WithheldShare[]>();
  for (const s of shares)
    sharesByGroup.set(s.groupKey, [...(sharesByGroup.get(s.groupKey) ?? []), s]);
  let unallocated = 0;
  for (const w of withheld) {
    const own = sharesByGroup.get(w.groupKey) ?? [];
    let placed = 0;
    if (own.length > 0) {
      for (const s of own) {
        perLine.set(s.lineId, Math.max(perLine.get(s.lineId) ?? 0, s.share));
        placed += s.share;
      }
    } else {
      // A result with no line shares at all holds its whole amount as unallocated (BR3.1), yet
      // that money is on its lines (R-25); any other result's unallocated part is on no line.
      let left =
        w.reason === "missing-line-shares"
          ? w.affectedAmount
          : w.affectedAmount - w.unallocatedDifference;
      for (const id of w.lineIds) {
        if (left <= 0) break;
        const room = Math.max(0, index.line(id)?.netAmount ?? 0);
        const share = Math.min(room, left);
        perLine.set(id, Math.max(perLine.get(id) ?? 0, share));
        placed += share;
        left -= share;
      }
    }
    unallocated += Math.max(0, w.affectedAmount - placed);
  }
  let onLines = 0;
  for (const [id, share] of perLine) {
    // Only lines on bills in the case total count, as for the shown findings (review R-03).
    if (!index.inCaseTotal(id)) continue;
    onLines += Math.max(0, share - (covered.get(id) ?? 0));
  }
  return { onLines, unallocated };
}

/** Builds the Bill Breakdown numbers (BR5). */
export function buildBreakdown(
  shown: readonly MoneyFinding[],
  withheld: readonly WithheldFinding[],
  withheldShares: readonly WithheldShare[],
  index: LineIndex,
): Result<StoredBreakdown> {
  const details = index.details;
  // Review R-03: flagged line money is counted on the same bills as the read lines, the bills in
  // the case total (BR5.3). A finding on a checked bill outside the case total keeps its amount in
  // the findings part, but its line money is not in the breakdown, so it cannot lower Explained or
  // raise the credit note by money that was never in the bill total.
  const lines = reconcileLines(
    shown.map((f) => ({
      ...f,
      shares: new Map([...f.shares].filter(([id]) => index.inCaseTotal(id))),
    })),
  );
  const flagged = { ...lines.byClass };
  const hidden = withheldMoney(withheld, withheldShares, lines.covered, index);
  // Totals money: unallocated differences of the shown findings, strongest class first.
  const totals = shown
    .map((f) => ({ cls: moneyClass(f.findingClass, f.confidence), amount: f.unallocated }))
    .filter((t) => t.cls !== "explained" && t.amount > 0)
    .sort((a, b) => classRank(a.cls) - classRank(b.cls) || b.amount - a.amount);
  const noFlags = withheld.length === 0;

  if (details.billTotal === undefined) {
    // BR5.7: three parts; nothing for Explained to be the remainder of.
    for (const t of totals) flagged[t.cls as "likely-error" | "worth-asking"] += t.amount;
    const notAssessed = details.unassessedAmount + hidden.onLines + hidden.unallocated;
    if (flagged["likely-error"] < 0 || flagged["worth-asking"] < 0 || notAssessed < 0) {
      return fail("INTERNAL", "a breakdown part is below zero");
    }
    return ok({
      totalRead: false,
      likelyErrors: flagged["likely-error"],
      worthAsking: flagged["worth-asking"],
      notAssessed,
      reassure: noFlags && flagged["likely-error"] === 0 && flagged["worth-asking"] === 0,
      creditNote: false,
    });
  }

  const billTotal = details.billTotal;
  const readLines = index.readLinesTotal();
  const gap = billTotal - readLines - details.unassessedAmount;
  let room = Math.max(gap, 0);
  let totalsMoney = 0;
  for (const t of totals) {
    const take = Math.min(room, t.amount);
    flagged[t.cls as "likely-error" | "worth-asking"] += take;
    totalsMoney += take;
    room -= take;
  }
  const hiddenTotals = Math.min(room, hidden.unallocated);
  room -= hiddenTotals;
  const withheldTotal = hidden.onLines + hiddenTotals;
  let explained =
    gap >= 0
      ? readLines - lines.total - hidden.onLines + (gap - totalsMoney - hiddenTotals)
      : readLines - lines.total - hidden.onLines + gap;
  let creditNote = false;
  if (explained < 0) {
    // Flagged money already offset by credits or a printed total below the lines (BR5.4).
    let shortfall = -explained;
    for (const cls of ["worth-asking", "likely-error"] as const) {
      const take = Math.min(shortfall, flagged[cls]);
      flagged[cls] -= take;
      shortfall -= take;
    }
    if (shortfall > 0) return fail("INTERNAL", "the breakdown cannot be balanced");
    explained = 0;
    creditNote = true;
  }
  const notAssessed = details.unassessedAmount + withheldTotal;
  const parts = [flagged["likely-error"], flagged["worth-asking"], explained, notAssessed];
  if (parts.some((p) => p < 0 || !Number.isSafeInteger(p))) {
    return fail("INTERNAL", "a breakdown part is below zero");
  }
  if (lines.total > index.positiveLinesTotal()) {
    return fail("INTERNAL", "line money is above the read lines");
  }
  if (totalsMoney > Math.max(gap, 0)) return fail("INTERNAL", "totals money is above the gap");
  if (parts.reduce((s, p) => s + p, 0) !== billTotal) {
    return fail("INTERNAL", "the breakdown does not add up to the bill total");
  }
  return ok({
    totalRead: true,
    billTotal,
    likelyErrors: flagged["likely-error"],
    worthAsking: flagged["worth-asking"],
    explained,
    notAssessed,
    reassure: noFlags && flagged["likely-error"] === 0 && flagged["worth-asking"] === 0,
    creditNote,
  });
}
