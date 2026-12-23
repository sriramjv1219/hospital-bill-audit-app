import { percent, toRunSummary, type RunSummary } from "@/units/internal-ui/quality/quality";
import {
  SERIES_COLOURS,
  type FigureRow,
  type FigureSeries,
} from "@/units/internal-ui/quality/figures";
import { t } from "@/text/catalogue";

/*
 * The run page's and the dashboard's panels from their API answers (internal-ui W16 step 3, W18;
 * BR5.2, BR5.3; code-generation Step 42). Every field is read defensively: an absent or odd figure
 * becomes "not measured", never zero. A check's precision and missed-issue rate are not measured
 * when the run had no bill with that check's error (W18 step 3).
 */

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const fraction = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : undefined;
const count = (v: unknown): number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0;
const CHECK_ID = /^[A-Za-z0-9._:+-]{1,80}$/;

/** The reading targets (test-set-quality BR9.4): 95% of lines on PDFs, 90% on photos. */
export const READING_TARGETS = Object.freeze({ pdf: 0.95, photo: 0.9 });

/** The series of the reading-accuracy panels. */
export const READING_SERIES: readonly FigureSeries[] = Object.freeze([
  { key: "accuracy", label: t("internal.chart.lines-read"), color: SERIES_COLOURS.first },
  { key: "target", label: t("internal.chart.target"), color: SERIES_COLOURS.target },
]);

/** The series of the run page's per-check panel. */
export const CHECK_SERIES: readonly FigureSeries[] = Object.freeze([
  { key: "precision", label: t("internal.chart.precision"), color: SERIES_COLOURS.first },
  { key: "missed", label: t("internal.chart.missed"), color: SERIES_COLOURS.second },
]);

/** The series of the dashboard's precision panel. */
export const PRECISION_SERIES: readonly FigureSeries[] = Object.freeze([
  { key: "precision", label: t("internal.chart.precision"), color: SERIES_COLOURS.first },
  { key: "target", label: t("internal.chart.target"), color: SERIES_COLOURS.target },
]);

/** The series of the dashboard's missed-issue panel. */
export const MISSED_SERIES: readonly FigureSeries[] = Object.freeze([
  { key: "missed", label: t("internal.chart.missed"), color: SERIES_COLOURS.second },
]);

/** The series of the dashboard's ratings panel (counts of findings). */
export const RATING_SERIES: readonly FigureSeries[] = Object.freeze([
  { key: "helpful", label: t("internal.chart.helpful"), color: SERIES_COLOURS.first },
  { key: "notHelpful", label: t("internal.chart.not-helpful"), color: SERIES_COLOURS.second },
  { key: "wrong", label: t("internal.chart.wrong"), color: SERIES_COLOURS.target },
]);

/** A fraction as the percentage the panels show. */
export const asPercent = (value: number): string => percent(value);
/** A count as the panels show it. */
export const asCount = (value: number): string => String(Math.round(value));

/** One check's figures in a run (W16 step 3). */
export interface CheckRow extends FigureRow {
  readonly billsWithError: number;
  readonly billsWithout: number;
}

/** The two reading-accuracy rows, PDF then photo. */
export function readingRows(pdf: unknown, photo: unknown): FigureRow[] {
  return [
    {
      key: "pdf",
      label: t("internal.chart.pdf"),
      values: { accuracy: fraction(pdf), target: READING_TARGETS.pdf },
    },
    {
      key: "photo",
      label: t("internal.chart.photo"),
      values: { accuracy: fraction(photo), target: READING_TARGETS.photo },
    },
  ];
}

/** The per-check rows of a run, in check order; not measured where no bill had the error. */
export function checkRowsOf(perCheck: unknown): CheckRow[] {
  if (!Array.isArray(perCheck)) return [];
  return perCheck
    .map(record)
    .filter((c) => typeof c.checkId === "string" && CHECK_ID.test(c.checkId))
    .map((c) => {
      const billsWithError = count(c.billsWithError);
      const measured = billsWithError > 0;
      return {
        key: c.checkId as string,
        label: c.checkId as string,
        billsWithError,
        billsWithout: count(c.billsWithout),
        values: {
          precision: measured ? fraction(c.precision) : undefined,
          missed: measured ? fraction(c.missedIssueRate) : undefined,
        },
      };
    })
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** A run page's data. */
export interface RunView {
  readonly summary: RunSummary;
  readonly reading: FigureRow[];
  readonly checks: CheckRow[];
}

/** The run of `GET accuracy-runs/{runId}`, or undefined when the answer is not a run. */
export function runViewOf(answer: unknown): RunView | undefined {
  const summary = toRunSummary(answer);
  if (!summary) return undefined;
  const a = record(answer);
  return {
    summary,
    reading: readingRows(a.lineAccuracyPdf, a.lineAccuracyPhoto),
    checks: checkRowsOf(a.perCheck),
  };
}

/** The dashboard's four panels and its latest run, or `noRun` before the first run (S14). */
export type DashboardView =
  | { readonly noRun: true }
  | {
      readonly noRun: false;
      readonly latestRun: RunSummary | undefined;
      readonly reading: FigureRow[];
      readonly precision: FigureRow[];
      /** Undefined: not measured, because no check had a bill with its error (W18 step 3). */
      readonly missed: FigureRow[] | undefined;
      /** Undefined: the ratings could not be read. */
      readonly ratings: FigureRow[] | undefined;
      readonly flagged: readonly string[];
    };

/** The ratings rows: findings per check, summed over the shown groups (counts only). */
export function ratingRowsOf(ratings: unknown): FigureRow[] | undefined {
  const r = record(ratings);
  if (r.state !== "available") return undefined;
  const grouped = record(r.ratings);
  const byCheck = new Map<string, { helpful: number; notHelpful: number; wrong: number }>();
  for (const group of Array.isArray(grouped.groups) ? grouped.groups.map(record) : []) {
    if (typeof group.checkId !== "string" || !CHECK_ID.test(group.checkId)) continue;
    const counts = record(group.ratings);
    const sum = byCheck.get(group.checkId) ?? { helpful: 0, notHelpful: 0, wrong: 0 };
    sum.helpful += count(counts.helpful);
    sum.notHelpful += count(counts.notHelpful);
    sum.wrong += count(counts.wrong);
    byCheck.set(group.checkId, sum);
  }
  const rows: FigureRow[] = [...byCheck.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([checkId, sum]) => ({ key: checkId, label: checkId, values: sum }));
  const other = record(grouped.other);
  if (typeof other.records === "number" && other.records > 0) {
    const counts = record(other.ratings);
    rows.push({
      key: "other",
      label: t("internal.chart.other-groups"),
      values: {
        helpful: count(counts.helpful),
        notHelpful: count(counts.notHelpful),
        wrong: count(counts.wrong),
      },
    });
  }
  return rows;
}

/** The dashboard of `GET dashboard` (W18). */
export function dashboardViewOf(answer: unknown): DashboardView {
  const a = record(answer);
  if (a.state !== "runs") return { noRun: true };
  const pdf = record(a.readingPdf);
  const photo = record(a.readingPhoto);
  const checks = Array.isArray(a.checks) ? a.checks.map(record) : [];
  const checkRows = checkRowsOf(
    checks.map((c) => ({ ...c, precision: c.latest, missedIssueRate: c.missedIssueRate })),
  );
  const targets = new Map(checks.map((c) => [String(c.checkId), fraction(c.target)]));
  const precision: FigureRow[] = checkRows.map((row) => ({
    key: row.key,
    label: row.label,
    values: { precision: row.values.precision, target: targets.get(row.key) },
  }));
  const overall = fraction(a.missedIssueRate);
  const missed =
    overall === undefined
      ? undefined
      : [
          { key: "all", label: t("internal.chart.all-checks"), values: { missed: overall } },
          ...checkRows
            .filter((row) => row.values.missed !== undefined)
            .map((row) => ({
              key: row.key,
              label: row.label,
              values: { missed: row.values.missed },
            })),
        ];
  const flagged = [
    ...(pdf.flagged === true ? [t("internal.chart.pdf")] : []),
    ...(photo.flagged === true ? [t("internal.chart.photo")] : []),
    ...checks
      .filter((c) => c.flagged === true && count(c.billsWithError) > 0)
      .map((c) => String(c.checkId)),
  ];
  return {
    noRun: false,
    latestRun: toRunSummary(a.latestRun),
    reading: readingRows(pdf.latest, photo.latest),
    precision,
    missed,
    ratings: ratingRowsOf(a.ratings),
    flagged,
  };
}
