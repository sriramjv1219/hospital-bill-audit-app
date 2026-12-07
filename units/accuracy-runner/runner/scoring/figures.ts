import type { CoverageFile } from "../model/billFiles";
import { FEATURES, type Feature } from "../model/common";
import type { BillOutcome, DetailReportBill, FeatureFigure } from "../model/runLog";
import { NOT_MEASURED_FIGURES } from "../model/runLog";
import { scoreFindings, type CheckedBill, type CheckFigures } from "./findings";
import { fractionOf, type BillLineScore, type Tally } from "./lines";

/*
 * The run's figures from its admitted bills (security-design.md sections 4.2a, 4.3 and 4.4; plan
 * Step 7). Only admitted bills reach this module: a refused bill feeds no figure. Which figures an
 * admitted bill feeds depends on what happened to it:
 *
 *   outcome             perBill and format figures   perCheck   coverage
 *   scored              yes (photo only if good)     yes        yes
 *   no-labelled-lines   no                           yes        yes
 *   reader-failed       no                           yes        yes
 *   checks-failed       yes                          no         yes
 *
 * A bill whose `labelled-bill.json` bill-analysis refuses is not admitted: it is `bad-file`,
 * refused like any other bad file, and feeds no figure, coverage included (Q9 A). `checks-failed`
 * is left for a check run that fails for another reason on a labelled bill it accepted.
 *
 * Every empty figure has a defined value that can never look like a pass (section 4.3).
 */

/** One admitted bill, after reading and checking. */
export interface AdmittedBill {
  readonly testBillId: string;
  readonly coverage: CoverageFile;
  /** The labelled lines in its answer key. */
  readonly labelledLines: number;
  /** Its reading score; absent when the reader failed on it. */
  readonly reading?: BillLineScore;
  /** Its checked LabelledBill; absent when the checks failed on it. */
  readonly checks?: CheckedBill;
}

/** A figure the run can report as not measured (NFR4.6; section 4.3). */
export type NotMeasured = (typeof NOT_MEASURED_FIGURES)[number];

/** The run's figures for the result file: per bill, by format, per check and per feature (contract C5; AC9.4.6). */
export interface RunFigures {
  readonly perBill: { testBillId: string; lineAccuracy: number; format: "pdf" | "photo" }[];
  readonly lineAccuracyPdf: number;
  readonly lineAccuracyPhoto: number;
  readonly perCheck: readonly CheckFigures[];
  readonly coverage: {
    byState: Record<string, number>;
    byHospitalType: Record<string, number>;
    byProcedure: Record<string, number>;
    byFormat: Record<string, number>;
    byCaptureQuality: Record<string, number>;
  };
  /** Each admitted bill's outcome, in the order given. */
  readonly outcomes: readonly { testBillId: string; outcome: BillOutcome; extraLines: number }[];
  /** The figures with nothing behind them, in a fixed order. */
  readonly notMeasured: readonly NotMeasured[];
  readonly features: Record<Feature, FeatureFigure>;
  readonly detail: readonly DetailReportBill[];
  /** Set when no bill feeds any figure: the run writes no result file (section 6). */
  readonly failure?: "nothing-scored";
}

/** What happened to an admitted bill (section 4.2a). */
export function outcomeOf(bill: AdmittedBill): BillOutcome {
  if (bill.labelledLines === 0) return "no-labelled-lines";
  if (!bill.reading) return "reader-failed";
  if (!bill.checks) return "checks-failed";
  return "scored";
}

/** True when the bill feeds `perBill` and the format figures. */
const feedsReading = (bill: AdmittedBill) => bill.labelledLines > 0 && bill.reading !== undefined;

function count(target: Record<string, number>, label: string): void {
  target[label] = (target[label] ?? 0) + 1;
}

function add(into: { correct: number; total: number }, tally: Tally): void {
  into.correct += tally.correct;
  into.total += tally.total;
}

/** Computes every figure of the run from its admitted bills and the snapshot's check IDs. */
export function runFigures(
  bills: readonly AdmittedBill[],
  snapshotCheckIds: readonly string[],
): RunFigures {
  const pdf = { correct: 0, total: 0 };
  const photo = { correct: 0, total: 0 };
  const featureTallies = Object.fromEntries(
    FEATURES.map((f) => [f, { correct: 0, total: 0 }]),
  ) as Record<Feature, { correct: number; total: number }>;
  const coverage = {
    byState: {} as Record<string, number>,
    byHospitalType: {} as Record<string, number>,
    byProcedure: {} as Record<string, number>,
    byFormat: {} as Record<string, number>,
    byCaptureQuality: {} as Record<string, number>,
  };
  const perBill: RunFigures["perBill"] = [];

  for (const bill of bills) {
    const c = bill.coverage;
    count(coverage.byState, c.state);
    count(coverage.byHospitalType, c.hospitalType);
    count(coverage.byProcedure, c.procedure);
    count(coverage.byFormat, c.format);
    count(coverage.byCaptureQuality, c.captureQuality);
    if (!feedsReading(bill)) continue;
    const reading = bill.reading!;
    perBill.push({
      testBillId: bill.testBillId,
      lineAccuracy: fractionOf(reading),
      format: c.format,
    });
    if (c.format === "pdf") add(pdf, reading);
    else if (c.captureQuality === "good") add(photo, reading);
    for (const feature of FEATURES) add(featureTallies[feature], reading.features[feature]);
  }

  const checked = bills.flatMap((b) => (b.checks ? [b.checks] : []));
  const findings = scoreFindings(snapshotCheckIds, checked);

  const features = Object.fromEntries(
    FEATURES.map((f) => {
      const t = featureTallies[f];
      return [f, { ...t, fraction: fractionOf(t), measured: t.total > 0 }];
    }),
  ) as Record<Feature, FeatureFigure>;

  const notMeasured: NotMeasured[] = [];
  if (pdf.total === 0) notMeasured.push("lineAccuracyPdf");
  if (photo.total === 0) notMeasured.push("lineAccuracyPhoto");
  for (const f of FEATURES) if (!features[f].measured) notMeasured.push(`feature:${f}`);

  const detail: DetailReportBill[] = bills.map((bill) => {
    const found = findings.details.get(bill.testBillId);
    return {
      testBillId: bill.testBillId,
      missedLines: feedsReading(bill) ? bill.reading!.missedLines.map(copyLine) : [],
      extraLines: feedsReading(bill) ? bill.reading!.extraLines.map(copyLine) : [],
      wrongFindings: found ? found.wrongFindings.map(copyRef) : [],
      missedIssues: found ? found.missedIssues.map(copyRef) : [],
    };
  });

  return {
    perBill,
    lineAccuracyPdf: fractionOf(pdf),
    lineAccuracyPhoto: fractionOf(photo),
    perCheck: findings.perCheck,
    coverage,
    outcomes: bills.map((bill) => ({
      testBillId: bill.testBillId,
      outcome: outcomeOf(bill),
      extraLines: bill.reading?.extra ?? 0,
    })),
    notMeasured,
    features,
    detail,
    ...(perBill.length === 0 && checked.length === 0 ? { failure: "nothing-scored" as const } : {}),
  };
}

const copyLine = (l: { page: number; cells: readonly { field: string; text: string }[] }) => ({
  page: l.page,
  cells: l.cells.map((c) => ({ field: c.field, text: c.text })),
});

const copyRef = (r: { checkId: string; lineIds: readonly string[] }) => ({
  checkId: r.checkId,
  lineIds: [...r.lineIds],
});
