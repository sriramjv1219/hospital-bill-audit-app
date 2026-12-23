"use client";

import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { usePagedRows } from "@/units/internal-ui/api/usePagedRows";
import { nextOf } from "@/units/internal-ui/library/items";
import { DataTable } from "@/units/internal-ui/parts/DataTable";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { t } from "@/text/catalogue";

/*
 * `/internal/admin/access-log` (internal-ui W21; frontend-components AccessLogPage; BR1.5; rules-
 * access BR11.6, BR11.7; code-generation Step 44), ops only: the entries newest first (the API's
 * order), 200 at a time with "Show more": when (IST), who, action, target type, target ID, outcome
 * and channel. There is no search box and no filter (BR1.5). Opening the log is itself logged by
 * rules-access.
 */
export const ACCESS_LOG_PATH = "/internal/admin/access-log";

/** One access-log entry as the page shows it. */
export interface LogRow {
  readonly accessLogId: string;
  readonly at: string;
  readonly staffId: string;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly outcome: string;
  readonly channel: string;
  readonly marker: string;
}

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const word = (v: unknown, max = 80): string => (typeof v === "string" && v.length <= max ? v : "");

/** The rows of `GET access-log`, in the API's order (newest first). */
export function logRowsOf(answer: unknown): LogRow[] {
  const rows = record(answer).rows;
  if (!Array.isArray(rows)) return [];
  return rows.map(record).flatMap((r) => {
    const accessLogId = word(r.accessLogId);
    if (!/^alg_[A-Za-z0-9_-]{22}$/.test(accessLogId)) return [];
    return [
      {
        accessLogId,
        at: word(r.at),
        staffId: word(r.staffId),
        action: word(r.action),
        targetType: word(r.targetType),
        targetId: word(r.targetId),
        outcome: word(r.outcome),
        channel: word(r.channel),
        marker: word(r.marker),
      },
    ];
  });
}

const dash = (v: string) => (v === "" ? "—" : v);

export function AccessLogPage({ client = tabClient() }: { readonly client?: ApiClient }) {
  const paged = usePagedRows<LogRow>("GET /access-log", {}, logRowsOf, nextOf, client);
  return (
    <section className="flex flex-col gap-4" data-testid="access-log-page">
      <h1 className="text-2xl font-semibold">{t("internal.log.heading")}</h1>
      <p>{t("internal.log.intro")}</p>
      <LoadState data={paged.first} pagePath={ACCESS_LOG_PATH}>
        {() => (
          <>
            <DataTable<LogRow>
              caption={t("internal.log.caption")}
              rows={paged.rows}
              rowKey={(r) => r.accessLogId}
              {...(paged.hasMore ? { onMore: paged.more } : {})}
              loadingMore={paged.loadingMore}
              columns={[
                { header: t("internal.log.when"), cell: (r) => <DateTime value={r.at} /> },
                { header: t("internal.log.who"), cell: (r) => dash(r.staffId) },
                {
                  header: t("internal.log.action"),
                  cell: (r) => (r.marker ? `${r.action} (${r.marker})` : r.action),
                },
                { header: t("internal.log.target-type"), cell: (r) => r.targetType },
                { header: t("internal.log.target-id"), cell: (r) => dash(r.targetId) },
                { header: t("internal.log.outcome"), cell: (r) => r.outcome },
                { header: t("internal.log.channel"), cell: (r) => r.channel },
              ]}
            />
            <ErrorSummary error={paged.moreError} />
          </>
        )}
      </LoadState>
    </section>
  );
}
