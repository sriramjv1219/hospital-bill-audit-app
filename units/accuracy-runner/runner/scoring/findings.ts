/*
 * Finding accuracy (security-design.md section 4.2; NFR4.2, NFR4.3; plan Step 7). The checks run on
 * each bill's LabelledBill, never on a reading, so a reading result never reaches a label. For a
 * check whose issue is labelled on lines, a finding is correct only if it names at least one of
 * those lines; for a whole-bill check (labelled with no lines), a finding is correct if the issue is
 * labelled on the bill. Every result a check returns counts as a finding. The labels and outcomes
 * are only read, never changed.
 */

/** The part of a C10 `CheckOutcome` scoring reads: its check, outcome and the lines it names. */
export interface ScoredOutcome {
  readonly checkId: string;
  readonly outcome: "finding" | "no-finding" | "could-not-run";
  readonly results?: readonly { readonly lineRefs: readonly { readonly lineId: string }[] }[];
}

/** A planted issue label: its check and the lines it is on (none: the whole bill). */
export interface ScoredLabel {
  readonly checkId: string;
  readonly lineIds: readonly string[];
}

/** One checked bill: its planted issue labels and the outcomes of `runChecksOnLabelled`. */
export interface CheckedBill {
  readonly testBillId: string;
  readonly issueLabels: readonly ScoredLabel[];
  readonly outcomes: readonly ScoredOutcome[];
}

/** One check's figures for the result file (contract C5). */
export interface CheckFigures {
  readonly checkId: string;
  readonly billsWithError: number;
  readonly billsWithout: number;
  readonly precision: number;
  readonly missedIssueRate: number;
}

/** A finding or an issue for the detailed report: its check and lines. */
export interface FindingRef {
  readonly checkId: string;
  readonly lineIds: string[];
}

/** One bill's wrong findings and missed issues, for the local-only report (section 5.4). */
export interface BillFindingDetail {
  readonly wrongFindings: readonly FindingRef[];
  readonly missedIssues: readonly FindingRef[];
}

/** The finding figures per check, with the detail for each bill (AC9.4.4; Q7 A). */
export interface FindingScores {
  /** Every check of the snapshot, sorted by check ID. */
  readonly perCheck: readonly CheckFigures[];
  /** The wrong findings and missed issues of each bill, by test-bill ID. */
  readonly details: ReadonlyMap<string, BillFindingDetail>;
}

const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Scores the findings of every checked bill, for every check of the snapshot. */
export function scoreFindings(
  snapshotCheckIds: readonly string[],
  bills: readonly CheckedBill[],
): FindingScores {
  const checkIds = [...new Set(snapshotCheckIds)].sort(byCode);
  const tallies = new Map(
    checkIds.map((id) => [id, { withError: 0, without: 0, findings: 0, correct: 0, missed: 0 }]),
  );
  const details = new Map<string, BillFindingDetail>();

  for (const bill of bills) {
    const labels = new Map(bill.issueLabels.map((l) => [l.checkId, l]));
    const wrongFindings: FindingRef[] = [];
    const missedIssues: FindingRef[] = [];
    for (const checkId of checkIds) {
      const tally = tallies.get(checkId)!;
      const label = labels.get(checkId);
      if (label) tally.withError += 1;
      else tally.without += 1;
      const results = bill.outcomes
        .filter((o) => o.checkId === checkId && o.outcome === "finding")
        .flatMap((o) => o.results ?? []);
      let covered = false;
      for (const result of results) {
        const lineIds = result.lineRefs.map((r) => r.lineId);
        const correct =
          label !== undefined &&
          (label.lineIds.length === 0 || lineIds.some((id) => label.lineIds.includes(id)));
        tally.findings += 1;
        if (correct) {
          tally.correct += 1;
          covered = true;
        } else {
          wrongFindings.push({ checkId, lineIds: [...lineIds].sort(byCode) });
        }
      }
      if (label && !covered) {
        tally.missed += 1;
        missedIssues.push({ checkId, lineIds: [...label.lineIds] });
      }
    }
    details.set(bill.testBillId, { wrongFindings, missedIssues });
  }

  const perCheck = checkIds.map((checkId) => {
    const t = tallies.get(checkId)!;
    return {
      checkId,
      billsWithError: t.withError,
      billsWithout: t.without,
      precision: t.findings === 0 ? 0 : t.correct / t.findings,
      missedIssueRate: t.withError === 0 ? 0 : t.missed / t.withError,
    };
  });
  return { perCheck, details };
}
