import type { ChartConfig } from "@/components/ui/chart";

/*
 * The figures of one chart panel (internal-ui W16, W18; BR5.2, BR5.3; code-generation Step 41).
 * Pure data, so the chart and its table are drawn from the same rows: the table is the chart's text
 * alternative and must say exactly what the chart draws. A figure that is not measured is
 * `undefined`: the table says "Not measured yet" and the chart draws nothing there, never a zero.
 */

/** One series of a panel: its key, words and design-system colour. */
export interface FigureSeries {
  readonly key: string;
  readonly label: string;
  readonly color: string;
}

/** One row of a panel: its words, and each series' figure (undefined when not measured). */
export interface FigureRow {
  readonly key: string;
  readonly label: string;
  readonly values: Readonly<Record<string, number | undefined>>;
}

/** One point the chart draws: the row's words and each series' figure, `null` when not measured. */
export type ChartPoint = { readonly label: string } & Readonly<
  Record<string, number | null | string>
>;

/** The series colours: the primary teal, the focus navy and the input grey (one light theme). */
export const SERIES_COLOURS = Object.freeze({
  first: "var(--primary)",
  second: "var(--ring)",
  target: "var(--border-input)",
});

/** The chart's points from the panel's rows: the same figures, `null` for a missing one. */
export function chartPointsOf(
  rows: readonly FigureRow[],
  series: readonly FigureSeries[],
): ChartPoint[] {
  return rows.map((row) => {
    const point: Record<string, number | null | string> = { label: row.label };
    for (const s of series) {
      const value = row.values[s.key];
      point[s.key] = typeof value === "number" && Number.isFinite(value) ? value : null;
    }
    return point as ChartPoint;
  });
}

/** The chart part's configuration from the series. */
export function chartConfigOf(series: readonly FigureSeries[]): ChartConfig {
  return Object.fromEntries(series.map((s) => [s.key, { label: s.label, color: s.color }]));
}

/** Whether a panel has any figure to draw. */
export function hasFigures(rows: readonly FigureRow[], series: readonly FigureSeries[]): boolean {
  return rows.some((row) => series.some((s) => typeof row.values[s.key] === "number"));
}
