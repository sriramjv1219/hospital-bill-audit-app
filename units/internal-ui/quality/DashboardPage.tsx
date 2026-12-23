"use client";

import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { useApiData } from "@/units/internal-ui/api/useApiData";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { ChartPanel } from "@/units/internal-ui/quality/ChartPanel";
import {
  asCount,
  asPercent,
  dashboardViewOf,
  MISSED_SERIES,
  PRECISION_SERIES,
  RATING_SERIES,
  READING_SERIES,
} from "@/units/internal-ui/quality/panels";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import { t, tf } from "@/text/catalogue";

/*
 * `/internal/quality/dashboard` (internal-ui W18; frontend-components DashboardPage; FR15.4, US10.3;
 * BR5.2, BR5.3; S14; code-generation Step 42), ops and domain admins: four chart panels for the
 * latest test run (reading accuracy, precision by check, missed-issue rate, user ratings from
 * consented records). Before the first run each panel says "No test run yet". A missed-issue rate
 * or a check figure that is not measured says so and is never drawn as zero. A flag only marks a
 * figure below its target; it switches nothing (test-set-quality BR9.4).
 */
export const DASHBOARD_PATH = "/internal/quality/dashboard";

export function DashboardPage({ client = tabClient() }: { readonly client?: ApiClient }) {
  const data = useApiData<unknown>("GET /dashboard", {}, client);
  return (
    <section className="flex flex-col gap-4" data-testid="dashboard-page">
      <h1 className="text-2xl font-semibold">{t("internal.dashboard.heading")}</h1>
      <LoadState data={data} pagePath={DASHBOARD_PATH}>
        {(answer) => {
          const view = dashboardViewOf(answer);
          const empty = view.noRun;
          const run = view.noRun ? undefined : view.latestRun;
          return (
            <>
              {run ? (
                <p data-testid="dashboard-latest">
                  {t("internal.dashboard.latest")} <DateTime value={run.ranAt} />.{" "}
                  <InternalLink
                    href={pathOf("/internal/quality/runs/{runId}", { runId: run.accuracyRunId })}
                    prefetch={false}
                  >
                    {t("internal.dashboard.open-run")}
                  </InternalLink>
                </p>
              ) : null}
              {!view.noRun && view.flagged.length > 0 ? (
                <p data-testid="dashboard-flagged">
                  {tf("internal.dashboard.flagged", { figures: view.flagged.join(", ") })}
                </p>
              ) : null}
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                <ChartPanel
                  testId="panel-reading"
                  title={t("internal.chart.reading-title")}
                  caption={t("internal.chart.reading-caption")}
                  rowHeader={t("internal.chart.format")}
                  series={READING_SERIES}
                  rows={view.noRun ? [] : view.reading}
                  format={asPercent}
                  percent
                  empty={empty}
                />
                <ChartPanel
                  testId="panel-precision"
                  title={t("internal.dashboard.precision-title")}
                  caption={t("internal.dashboard.precision-caption")}
                  rowHeader={t("internal.chart.check")}
                  series={PRECISION_SERIES}
                  rows={view.noRun ? [] : view.precision}
                  format={asPercent}
                  percent
                  empty={empty}
                  {...(!view.noRun && view.precision.length === 0
                    ? { notMeasured: t("internal.dashboard.no-checks") }
                    : {})}
                />
                <ChartPanel
                  testId="panel-missed"
                  title={t("internal.dashboard.missed-title")}
                  caption={t("internal.dashboard.missed-caption")}
                  rowHeader={t("internal.chart.check")}
                  series={MISSED_SERIES}
                  rows={view.noRun ? [] : (view.missed ?? [])}
                  format={asPercent}
                  percent
                  empty={empty}
                  {...(!view.noRun && view.missed === undefined
                    ? { notMeasured: t("internal.dashboard.missed-none") }
                    : {})}
                />
                <ChartPanel
                  testId="panel-ratings"
                  title={t("internal.dashboard.ratings-title")}
                  caption={t("internal.dashboard.ratings-caption")}
                  rowHeader={t("internal.chart.check")}
                  series={RATING_SERIES}
                  rows={view.noRun ? [] : (view.ratings ?? [])}
                  format={asCount}
                  empty={empty}
                  {...(!view.noRun && view.ratings === undefined
                    ? { notMeasured: t("internal.dashboard.ratings-unavailable") }
                    : !view.noRun && view.ratings?.length === 0
                      ? { notMeasured: t("internal.dashboard.ratings-none") }
                      : {})}
                />
              </div>
            </>
          );
        }}
      </LoadState>
    </section>
  );
}
