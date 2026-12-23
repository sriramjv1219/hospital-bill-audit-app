"use client";

import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { usePagedRows } from "@/units/internal-ui/api/usePagedRows";
import { nextOf } from "@/units/internal-ui/library/items";
import { DataTable } from "@/units/internal-ui/parts/DataTable";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { StateBadge } from "@/units/internal-ui/parts/StateBadge";
import { changeRowsOf, type ChangeView } from "@/units/internal-ui/rules/changes";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import { t } from "@/text/catalogue";

/*
 * `/internal/rules/changes` (internal-ui W7; frontend-components ChangeListPage; S17; code-generation
 * Step 24): pending and past changes, newest first, 200 a page, with who, what (the edit count and
 * the first targets), why, source and state. Each row links to its change page.
 */
export const CHANGE_LIST_PATH = "/internal/rules/changes";

/** The first targets of a change as one line, at most three named. */
export function targetsLine(change: ChangeView): string {
  const named = change.targets.slice(0, 3).map((tg) => `${tg.operation} ${tg.targetKey}`);
  const rest = change.editCount - named.length;
  return rest > 0 ? `${named.join(", ")} (+${rest})` : named.join(", ");
}

export function ChangeListPage({ client = tabClient() }: { readonly client?: ApiClient }) {
  const paged = usePagedRows<ChangeView>("GET /rules/changes", {}, changeRowsOf, nextOf, client);
  return (
    <section className="flex flex-col gap-4" data-testid="change-list">
      <h1 className="text-2xl font-semibold">{t("internal.changes.heading")}</h1>
      <LoadState data={paged.first} pagePath={CHANGE_LIST_PATH}>
        {() => (
          <>
            <DataTable<ChangeView>
              caption={t("internal.changes.caption")}
              rows={paged.rows}
              rowKey={(r) => r.changeId}
              {...(paged.hasMore ? { onMore: paged.more } : {})}
              loadingMore={paged.loadingMore}
              columns={[
                {
                  header: t("internal.change.heading"),
                  cell: (r) => (
                    <InternalLink href={`${CHANGE_LIST_PATH}/${r.changeId}`} prefetch>
                      {r.changeId}
                    </InternalLink>
                  ),
                },
                { header: t("internal.field.proposed-by"), cell: (r) => r.proposedBy },
                {
                  header: t("internal.field.proposed-at"),
                  cell: (r) => <DateTime value={r.proposedAt} />,
                },
                {
                  header: t("internal.field.edits"),
                  cell: (r) => `${r.editCount}: ${targetsLine(r)}`,
                },
                { header: t("internal.field.why"), cell: (r) => r.why },
                { header: t("internal.field.source"), cell: (r) => r.source },
                {
                  header: t("internal.change.status"),
                  cell: (r) => <StateBadge state={r.status} />,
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
