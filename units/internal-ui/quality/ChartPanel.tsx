"use client";

import dynamic from "next/dynamic";
import type { ReactNode } from "react";
import { DataTable } from "@/units/internal-ui/parts/DataTable";
import { hasFigures, type FigureRow, type FigureSeries } from "@/units/internal-ui/quality/figures";
import { t } from "@/text/catalogue";

/*
 * One chart panel (internal-ui W18; frontend-components ChartPanel; BR5.2, BR5.3, BR6.6; NFR11.1,
 * NFR11.3, NFR12.1; code-generation Step 41): a heading that names the chart, the chart, then
 * `FiguresTable` with a caption and the same figures. The table is drawn at once; the chart is a
 * `next/dynamic` chunk drawn in the browser only, so Recharts loads on the dashboard and the run
 * page and nowhere else. "No test run yet" before any run; "Not measured yet" for a figure that is
 * absent, never drawn as zero.
 */
const FigureChart = dynamic(
  () => import("@/units/internal-ui/quality/FigureChart").then((m) => m.FigureChart),
  { ssr: false, loading: () => null },
);

/** One extra column of the table (counts that the chart does not draw). */
export interface ExtraColumn {
  readonly header: string;
  readonly cell: (row: FigureRow) => ReactNode;
}

/** The figure of one cell in words: "Not measured yet" when absent. */
export function figureText(value: number | undefined, format: (value: number) => string): string {
  return typeof value === "number" && Number.isFinite(value)
    ? format(value)
    : t("internal.chart.not-measured");
}

/** The panel's figures as a table: one row per chart row, one column per series. */
export function FiguresTable({
  caption,
  rowHeader,
  series,
  rows,
  format,
  extra = [],
}: {
  readonly caption: string;
  readonly rowHeader: string;
  readonly series: readonly FigureSeries[];
  readonly rows: readonly FigureRow[];
  readonly format: (value: number) => string;
  readonly extra?: readonly ExtraColumn[];
}) {
  return (
    <DataTable<FigureRow>
      caption={caption}
      rows={rows}
      rowKey={(r) => r.key}
      columns={[
        { header: rowHeader, cell: (r) => r.label },
        ...series.map((s) => ({
          header: s.label,
          cell: (r: FigureRow) => figureText(r.values[s.key], format),
        })),
        ...extra,
      ]}
    />
  );
}

export function ChartPanel({
  title,
  caption,
  rowHeader,
  series,
  rows,
  format,
  percent = false,
  empty = false,
  notMeasured,
  extra,
  testId,
  children,
}: {
  readonly title: string;
  readonly caption: string;
  readonly rowHeader: string;
  readonly series: readonly FigureSeries[];
  readonly rows: readonly FigureRow[];
  readonly format: (value: number) => string;
  readonly percent?: boolean;
  /** No test run yet: the panel says so and draws nothing. */
  readonly empty?: boolean;
  /** The whole panel is not measured: this text, and nothing drawn. */
  readonly notMeasured?: string;
  readonly extra?: readonly ExtraColumn[];
  readonly testId: string;
  readonly children?: ReactNode;
}) {
  const nothing = empty
    ? t("internal.chart.no-run")
    : (notMeasured ?? (hasFigures(rows, series) ? undefined : t("internal.chart.not-measured")));
  return (
    <section
      className="flex flex-col gap-3 rounded-lg border border-border-input/40 p-4"
      data-testid={testId}
    >
      <h2 className="text-lg font-semibold">{title}</h2>
      {nothing !== undefined ? (
        <p data-testid="chart-nothing">{nothing}</p>
      ) : (
        <>
          <FigureChart
            title={title}
            series={series}
            rows={rows}
            format={format}
            percent={percent}
          />
          <FiguresTable
            caption={caption}
            rowHeader={rowHeader}
            series={series}
            rows={rows}
            format={format}
            {...(extra ? { extra } : {})}
          />
        </>
      )}
      {children}
    </section>
  );
}
