"use client";

import { useApiData } from "@/units/internal-ui/api/useApiData";
import type { ApiClient } from "@/units/internal-ui/api/ApiClient";
import { DataTable } from "@/units/internal-ui/parts/DataTable";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { StateBadge } from "@/units/internal-ui/parts/StateBadge";
import { checkRowsOf, classText, type CheckRow } from "@/units/internal-ui/rules/checks";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import { t } from "@/text/catalogue";

/*
 * `/internal/rules/checks` (internal-ui W5; frontend-components CheckListPage; code-generation Step
 * 20): every check with its ID, title, class, state, version, owner, review date and effective
 * date; each row links to its check page. Rule-library pages hold no test-set data, so links may
 * prefetch.
 */
export const CHECK_LIST_PATH = "/internal/rules/checks";

export function CheckListPage({ client }: { readonly client?: ApiClient }) {
  const data = useApiData<unknown>("GET /rules/checks", { query: { limit: 200 } }, client);
  return (
    <section className="flex flex-col gap-4" data-testid="check-list">
      <h1 className="text-2xl font-semibold">{t("internal.checks.heading")}</h1>
      <LoadState data={data} pagePath={CHECK_LIST_PATH}>
        {(answer) => (
          <DataTable<CheckRow>
            caption={t("internal.checks.caption")}
            rows={checkRowsOf(answer)}
            rowKey={(r) => r.checkId}
            columns={[
              {
                header: t("internal.field.check"),
                cell: (r) => (
                  <InternalLink href={`${CHECK_LIST_PATH}/${r.checkId}`} prefetch>
                    {r.code}
                  </InternalLink>
                ),
              },
              { header: t("internal.field.title"), cell: (r) => r.title },
              { header: t("internal.field.class"), cell: (r) => classText(r.checkClass) },
              { header: t("internal.field.state"), cell: (r) => <StateBadge state={r.state} /> },
              { header: t("internal.field.version"), cell: (r) => r.libraryVersion },
              { header: t("internal.field.owner"), cell: (r) => r.owner },
              {
                header: t("internal.field.review-date"),
                cell: (r) => <DateTime value={r.reviewDate} dateOnly />,
              },
              {
                header: t("internal.field.effective-from"),
                cell: (r) => <DateTime value={r.effectiveFrom} dateOnly />,
              },
            ]}
          />
        )}
      </LoadState>
    </section>
  );
}
