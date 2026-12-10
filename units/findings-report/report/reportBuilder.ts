import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import type { CheckRunId } from "@/contracts/types/ids";
import type { RuleSnapshot, RunPurpose } from "@/contracts/types/shapes";
import { ok } from "@/contracts/server/errors/result";
import { CATEGORIES, type Category } from "@/contracts/server/vocabulary/vocabulary";
import type { BuiltFindings } from "@/units/findings-report/build/findingBuilder";
import { reconciledTotal } from "@/units/findings-report/build/money/money";
import type { LineIndex } from "@/units/findings-report/build/lineIndex";
import type { FirstLookSummary, ReportHead } from "@/units/findings-report/model/stored";
import { STORED_SCHEMA_VERSION } from "@/units/findings-report/model/stored";
import { buildBreakdown, moneyFindings } from "@/units/findings-report/report/breakdown";
import { buildChecksPart, stillCheckingChecks } from "@/units/findings-report/report/checksPart";
import { buildLadder, type Timeline } from "@/units/findings-report/report/ladder";
import { letterOffers } from "@/units/findings-report/report/ranking";

/*
 * The ReportBuilder (W2 steps 2 to 6; BR5, BR8.2 to BR8.9, BR10.2 to BR10.4, BR13): the parts of a
 * revision that the build fixes, as numbers and keys: the Bill Breakdown, the reconciled total,
 * the checks part, the ladder, the letter offers, the NPPA pointer and the Complex note. They are
 * mark-neutral and audience-neutral; the ContentAssembler words them and applies the marks and
 * the audience when content is served (BR11.4). A first-look revision (R-08) keeps the checks part
 * still checking and offers no letter, NPPA pointer or Complex note.
 */

/** What the ReportBuilder needs beyond the built findings. */
export interface ReportBuildInput {
  readonly purpose: RunPurpose;
  readonly snapshot: RuleSnapshot;
  /**
   * The grievance timelines, or `undefined` before they are read: `buildFindings` leaves the ladder
   * empty for `buildReport` to fill, and logs no `timeline-missing` for steps not yet looked up.
   */
  readonly timelines: readonly Timeline[] | undefined;
  readonly generatedAt: string;
}

/** Builds a revision's report head (W2 step 3). */
export function buildReportHead(built: BuiltFindings, input: ReportBuildInput): Result<ReportHead> {
  const breakdown = buildBreakdown(
    moneyFindings(built.findings, built.evidence),
    built.withheld,
    built.withheldShares,
    built.index,
  );
  if (!breakdown.ok) return breakdown;
  const full = input.purpose === "full";
  const findings = built.findings;
  return ok({
    purpose: input.purpose,
    generatedAt: input.generatedAt,
    breakdown: breakdown.value,
    reconciledTotal: reconciledTotal(breakdown.value.likelyErrors, breakdown.value.worthAsking),
    checks: full ? buildChecksPart(input.snapshot, built.checks) : stillCheckingChecks(),
    ladder: input.timelines ? buildLadder(input.timelines) : [],
    letterOffers: full ? letterOffers(findings, built.index.details.billStage) : [],
    nppaPointer: full && findings.some((f) => f.kind === "finding" && f.priceBreach),
    complexNote: full && findings.some((f) => f.complexLabel),
  });
}

/** The three categories with the largest amount read, ties by Category order (BR7.4). */
export function largestCategories(index: LineIndex): Category[] {
  const sums = new Map<Category, number>();
  for (const line of index.details.lines) {
    sums.set(line.category, (sums.get(line.category) ?? 0) + line.netAmount);
  }
  return CATEGORIES.filter((c) => sums.has(c))
    .map((c, order) => ({ c, order, sum: sums.get(c)! }))
    .sort((a, b) => b.sum - a.sum || a.order - b.order)
    .slice(0, 3)
    .map((x) => x.c);
}

/** The first look of a first-look run (BR7.1 to BR7.4). */
export function buildFirstLook(
  built: Pick<BuiltFindings, "findings" | "index">,
  checkRunId: CheckRunId,
  revision: number,
  builtAt: string,
): FirstLookSummary {
  const counted = built.findings.filter(
    (f) => f.kind === "finding" && f.findingClass !== "explained",
  );
  const counts = new Map<Category, number>();
  for (const f of counted) counts.set(f.category, (counts.get(f.category) ?? 0) + 1);
  const topics = CATEGORIES.filter((c) => counts.has(c))
    .map((c, order) => ({ c, order, n: counts.get(c)! }))
    .sort((a, b) => b.n - a.n || a.order - b.order)
    .map((x) => x.c);
  const d = built.index.details;
  return {
    schemaVersion: STORED_SCHEMA_VERSION,
    checkRunId,
    revision,
    count: counted.length,
    topics,
    ...(d.billTotal !== undefined ? { totalBilled: d.billTotal } : {}),
    ...(d.advancesPaid !== undefined ? { advancesPaid: d.advancesPaid } : {}),
    ...(d.balanceDue !== undefined ? { balanceDue: d.balanceDue } : {}),
    largestCategories: largestCategories(built.index),
    builtAt,
  };
}
