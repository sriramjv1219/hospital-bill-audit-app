"use client";

import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { useApiData } from "@/units/internal-ui/api/useApiData";
import { DataTable } from "@/units/internal-ui/parts/DataTable";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { TEST_SET } from "@/units/internal-ui/testset/bills";
import { t, tf, type TextKey } from "@/text/catalogue";

/*
 * `/internal/test-set/coverage` (internal-ui W15; FR16.1, FR16.10; code-generation Step 39): the
 * in-set bills against the 300 to 500 target, and the counts by State, hospital type, procedure,
 * format, capture quality, bill type and discharge summary. Each count has a plain bar (a native
 * `<progress>`, so no inline style) with the number in text beside it.
 */

/** The coverage report, field by field. */
export interface CoverageReportView {
  readonly inSet: number;
  readonly floor: number;
  readonly ceiling: number;
  readonly byLabel: readonly {
    readonly attribute: string;
    readonly counts: readonly [string, number][];
  }[];
}

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);

/** The report of `GET test-bills/coverage`. */
export function coverageReportOf(answer: unknown): CoverageReportView {
  const a = record(answer);
  const byLabel = Object.entries(record(a.byLabel)).map(([attribute, counts]) => ({
    attribute,
    counts: Object.entries(record(counts))
      .map(([label, n]) => [label, count(n)] as [string, number])
      .sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)),
  }));
  return {
    inSet: count(a.inSet),
    floor: count(a.floor) || 300,
    ceiling: count(a.ceiling) || 500,
    byLabel,
  };
}

const ATTRIBUTE_TEXT: Readonly<Record<string, TextKey>> = {
  indianState: "internal.add.indian-state",
  hospitalType: "internal.add.hospital-type",
  procedureType: "internal.add.procedure",
  documentFormat: "internal.add.format",
  captureQuality: "internal.add.quality",
  billType: "internal.add.bill-type",
  hasDischargeSummary: "internal.add.discharge",
};

export function CoveragePage({ client = tabClient() }: { readonly client?: ApiClient }) {
  const data = useApiData<unknown>("GET /test-bills/coverage", {}, client);
  return (
    <section className="flex flex-col gap-4" data-testid="coverage-page">
      <h1 className="text-2xl font-semibold">{t("internal.coverage.heading")}</h1>
      <LoadState data={data} pagePath={TEST_SET.coverage}>
        {(answer) => {
          const report = coverageReportOf(answer);
          const most = Math.max(1, ...report.byLabel.flatMap((b) => b.counts.map(([, n]) => n)));
          return (
            <>
              <p data-testid="coverage-total">
                {tf("internal.coverage.total", {
                  count: report.inSet,
                  floor: report.floor,
                  ceiling: report.ceiling,
                })}
              </p>
              <progress
                className="h-4 w-full max-w-xl"
                value={Math.min(report.inSet, report.ceiling)}
                max={report.ceiling}
                aria-label={t("internal.coverage.target")}
              />
              {report.inSet < report.floor ? (
                <p data-testid="coverage-short">
                  {tf("internal.coverage.short", { missing: report.floor - report.inSet })}
                </p>
              ) : null}
              {report.byLabel.length === 0 ? (
                <p data-testid="coverage-none">{t("internal.coverage.none")}</p>
              ) : null}
              {report.byLabel.map((b) => {
                const name = ATTRIBUTE_TEXT[b.attribute];
                return (
                  <DataTable<[string, number]>
                    key={b.attribute}
                    caption={name ? t(name) : b.attribute}
                    rows={b.counts}
                    rowKey={([label]) => label}
                    columns={[
                      { header: t("internal.coverage.label"), cell: ([label]) => label },
                      { header: t("internal.coverage.count"), cell: ([, n]) => String(n) },
                      {
                        header: t("internal.coverage.bar"),
                        cell: ([, n]) => (
                          <progress className="h-3 w-40" value={n} max={most} aria-hidden="true" />
                        ),
                      },
                    ]}
                  />
                );
              })}
            </>
          );
        }}
      </LoadState>
    </section>
  );
}
