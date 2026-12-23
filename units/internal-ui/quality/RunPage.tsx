"use client";

import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { useApiData } from "@/units/internal-ui/api/useApiData";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { ChartPanel } from "@/units/internal-ui/quality/ChartPanel";
import {
  asPercent,
  CHECK_SERIES,
  READING_SERIES,
  runViewOf,
  type CheckRow,
} from "@/units/internal-ui/quality/panels";
import { RUNS_PATH } from "@/units/internal-ui/quality/RunListPage";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import { t, tf } from "@/text/catalogue";

/*
 * `/internal/quality/runs/{runId}` (internal-ui W16 step 3; frontend-components RunPage; BR5.2,
 * BR5.3; code-generation Step 42), ops and domain admins: the run's facts, a chart panel for line
 * accuracy on PDF and photo bills, a chart panel for precision and missed-issue rate by check with
 * the bills with and without the error, and the bills since withdrawn ("counts kept").
 */
export function RunPage({
  runId,
  pagePath,
  client = tabClient(),
}: {
  readonly runId: string;
  readonly pagePath: string;
  readonly client?: ApiClient;
}) {
  const data = useApiData<unknown>("GET /accuracy-runs/{runId}", { params: { runId } }, client);
  return (
    <section className="flex flex-col gap-4" data-testid="run-page">
      <h1 className="text-2xl font-semibold">{tf("internal.run.heading", { id: runId })}</h1>
      <LoadState data={data} pagePath={pagePath}>
        {(answer) => {
          const run = runViewOf(answer);
          if (!run) return <p data-testid="run-missing">{t("internal.run.missing")}</p>;
          const s = run.summary;
          return (
            <>
              <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
                <dt className="font-medium">{t("internal.runs.ran-at")}</dt>
                <dd>
                  <DateTime value={s.ranAt} />
                </dd>
                <dt className="font-medium">{t("internal.run.bills")}</dt>
                <dd data-testid="run-bills">
                  {tf("internal.run.bill-counts", {
                    bills: s.bills,
                    real: s.realBills,
                    synthetic: Math.max(0, s.bills - s.realBills),
                  })}
                </dd>
                <dt className="font-medium">{t("internal.run.library")}</dt>
                <dd>{s.ruleLibraryVersion}</dd>
                <dt className="font-medium">{t("internal.runs.service")}</dt>
                <dd>{s.serviceApproved ? t("internal.form.yes") : t("internal.form.no")}</dd>
              </dl>
              <p data-testid="run-withdrawn">
                {s.withdrawnSince > 0
                  ? tf("internal.promotions.counts-kept", { count: s.withdrawnSince })
                  : t("internal.run.none-withdrawn")}
              </p>
              <ChartPanel
                testId="run-reading"
                title={t("internal.chart.reading-title")}
                caption={t("internal.chart.reading-caption")}
                rowHeader={t("internal.chart.format")}
                series={READING_SERIES}
                rows={run.reading}
                format={asPercent}
                percent
              />
              <ChartPanel
                testId="run-checks"
                title={t("internal.run.checks-title")}
                caption={t("internal.run.checks-caption")}
                rowHeader={t("internal.chart.check")}
                series={CHECK_SERIES}
                rows={run.checks}
                format={asPercent}
                percent
                {...(run.checks.length === 0 ? { notMeasured: t("internal.run.no-checks") } : {})}
                extra={[
                  {
                    header: t("internal.run.with-error"),
                    cell: (r) => String((r as CheckRow).billsWithError),
                  },
                  {
                    header: t("internal.run.without"),
                    cell: (r) => String((r as CheckRow).billsWithout),
                  },
                ]}
              />
              <p>
                <InternalLink href={RUNS_PATH} prefetch={false} className="underline">
                  {t("internal.run.back")}
                </InternalLink>
              </p>
            </>
          );
        }}
      </LoadState>
    </section>
  );
}
