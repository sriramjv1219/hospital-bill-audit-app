// The change notice between two full reports (BR6.5; W17 step 3; US3.5, US6.7; S13, S14, S34). A
// pure function of the shown full report and the new one: findings added and removed by finding ID,
// the change of "total potentially affected" (likely errors plus worth asking, in paise), and the
// plain names of removed findings the family had marked Will ask. A first-look revision is never
// compared, a revision that is not greater is ignored, and an unchanged report gives no notice, so
// a family is never told that every finding was removed when only the purpose changed.
import { formatRupees } from "@/contracts/shared/format/money";
import type { ReportContent } from "@/contracts/types/shapes";
import { t, tf } from "@/text/catalogue";

/** A finding as `ReportContent` gives it. */
export type ReportFinding =
  ReportContent["findingsByCategory"]["groups"][number]["findings"][number];

/** What changed between two full reports. */
export interface ReportChange {
  readonly added: number;
  readonly removed: number;
  /** New total potentially affected minus the old one, in paise (signed). */
  readonly deltaPaise: number;
  /** Plain names of removed findings that were marked Will ask, in report order. */
  readonly namedOut: readonly string[];
}

/** Every finding of a report: the category groups, then the folded group. */
export function findingsOf(report: ReportContent): ReportFinding[] {
  const parts = report.findingsByCategory;
  return [...parts.groups.flatMap((g) => g.findings), ...parts.folded.findings];
}

/** Likely errors plus worth asking, in paise (an absent figure counts as nothing). */
export function affectedPaise(report: ReportContent): number {
  const b = report.billBreakdown;
  return (b.likelyErrors ?? 0) + (b.worthAsking ?? 0);
}

/**
 * What changed from `previous` to `current`, or undefined when the two are not both full reports
 * or `current` is not a newer revision. An unchanged report gives a change of all zeros.
 */
export function reportChange(
  previous: ReportContent,
  current: ReportContent,
): ReportChange | undefined {
  if (previous.purpose !== "full" || current.purpose !== "full") return undefined;
  if (current.revision <= previous.revision) return undefined;
  const before = findingsOf(previous);
  const after = findingsOf(current);
  const beforeIds = new Set(before.map((f) => f.findingId));
  const afterIds = new Set(after.map((f) => f.findingId));
  const gone = before.filter((f) => !afterIds.has(f.findingId));
  return {
    added: after.filter((f) => !beforeIds.has(f.findingId)).length,
    removed: gone.length,
    deltaPaise: affectedPaise(current) - affectedPaise(previous),
    namedOut: gone.filter((f) => f.mark === "will-ask").map((f) => f.plainName),
  };
}

/** The notice's sentences for a change, in order; none for an unchanged report. */
export function noticeSentences(change: ReportChange): string[] {
  if (change.added === 0 && change.removed === 0 && change.deltaPaise === 0) return [];
  const sentences = [t("family.report.notice.updated")];
  if (change.removed === 1) sentences.push(t("family.report.notice.removed-one"));
  else if (change.removed > 1) {
    sentences.push(tf("family.report.notice.removed", { count: change.removed }));
  }
  if (change.added === 1) sentences.push(t("family.report.notice.added-one"));
  else if (change.added > 1) {
    sentences.push(tf("family.report.notice.added", { count: change.added }));
  }
  if (change.deltaPaise !== 0) {
    sentences.push(
      tf("family.report.notice.total", { amount: formatRupees(Math.abs(change.deltaPaise)) }),
    );
  }
  if (change.namedOut.length > 0) {
    sentences.push(tf("family.report.notice.named-out", { names: change.namedOut.join(", ") }));
  }
  return sentences;
}

/**
 * The change notice between the shown full report and a newer one (BR6.5), or undefined when
 * there is nothing to say. This is the provider's `changeNotice` loader dependency.
 */
export function changeNotice(previous: ReportContent, current: ReportContent): string | undefined {
  const change = reportChange(previous, current);
  if (!change) return undefined;
  const sentences = noticeSentences(change);
  return sentences.length > 0 ? sentences.join(" ") : undefined;
}
