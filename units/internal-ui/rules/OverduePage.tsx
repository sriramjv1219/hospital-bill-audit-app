"use client";

import { REFERENCE_LISTS } from "@/contracts/shared/library/vocabulary";
import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { usePagedRows } from "@/units/internal-ui/api/usePagedRows";
import { nextOf } from "@/units/internal-ui/library/items";
import { DataTable } from "@/units/internal-ui/parts/DataTable";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import { t } from "@/text/catalogue";

/*
 * `/internal/rules/overdue` (internal-ui W8; frontend-components OverduePage; BR1.3, BR9.6; code-
 * generation Step 25): items whose review date has passed or whose owner is inactive, oldest review
 * date first, 200 a page, each with a link to the page where it is edited.
 */
export const OVERDUE_PATH = "/internal/rules/overdue";

/** One overdue item. */
export interface OverdueRow {
  readonly itemType: string;
  readonly itemKey: string;
  readonly revision: number;
  readonly owner: string;
  readonly reviewDate: string;
  readonly reason: "review-date-passed" | "owner-inactive";
}

/** The rows of an overdue answer. */
export function overdueRowsOf(answer: unknown): OverdueRow[] {
  const rows = (answer as { rows?: unknown } | null)?.rows;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((raw) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    if (typeof r.itemType !== "string" || typeof r.itemKey !== "string") return [];
    const reason = r.reason === "owner-inactive" ? "owner-inactive" : "review-date-passed";
    return [
      {
        itemType: r.itemType,
        itemKey: r.itemKey,
        revision: typeof r.revision === "number" ? r.revision : 0,
        owner: typeof r.owner === "string" ? r.owner : "",
        reviewDate: typeof r.reviewDate === "string" ? r.reviewDate : "",
        reason,
      },
    ];
  });
}

/** Where an item is edited: its check page, its list's page, the catalogue or the settings. */
export function editAddress(row: Pick<OverdueRow, "itemType" | "itemKey">): string | undefined {
  switch (row.itemType) {
    case "check":
      return /^chk_[a-z0-9-]{1,59}$/.test(row.itemKey)
        ? `/internal/rules/checks/${row.itemKey}`
        : undefined;
    case "reference-item": {
      const list = row.itemKey.split("/")[0] ?? "";
      return (REFERENCE_LISTS as readonly string[]).includes(list)
        ? `/internal/rules/reference-items?list=${list}`
        : undefined;
    }
    case "catalogue-entry":
      return "/internal/rules/catalogue";
    case "labelling-settings":
      return "/internal/rules/labelling-settings";
    default:
      return undefined;
  }
}

export function OverduePage({ client = tabClient() }: { readonly client?: ApiClient }) {
  const paged = usePagedRows<OverdueRow>("GET /rules/overdue", {}, overdueRowsOf, nextOf, client);
  return (
    <section className="flex flex-col gap-4" data-testid="overdue">
      <h1 className="text-2xl font-semibold">{t("internal.overdue.heading")}</h1>
      <LoadState data={paged.first} pagePath={OVERDUE_PATH}>
        {() => (
          <>
            <DataTable<OverdueRow>
              caption={t("internal.overdue.caption")}
              rows={paged.rows}
              rowKey={(r) => `${r.itemType}:${r.itemKey}`}
              {...(paged.hasMore ? { onMore: paged.more } : {})}
              loadingMore={paged.loadingMore}
              columns={[
                {
                  header: t("internal.field.item"),
                  cell: (r) => {
                    const href = editAddress(r);
                    return href ? (
                      <InternalLink href={href} prefetch>
                        {r.itemKey}
                      </InternalLink>
                    ) : (
                      r.itemKey
                    );
                  },
                },
                { header: t("internal.field.version"), cell: (r) => String(r.revision) },
                { header: t("internal.field.owner"), cell: (r) => r.owner },
                {
                  header: t("internal.field.review-date"),
                  cell: (r) => <DateTime value={r.reviewDate} dateOnly />,
                },
                {
                  header: t("internal.field.reason"),
                  cell: (r) => t(`internal.overdue.${r.reason}`),
                },
              ]}
            />
            {paged.moreError ? <ErrorSummary error={paged.moreError} /> : null}
          </>
        )}
      </LoadState>
    </section>
  );
}
