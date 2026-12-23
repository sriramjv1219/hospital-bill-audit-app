"use client";

import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { usePagedRows } from "@/units/internal-ui/api/usePagedRows";
import { nextOf } from "@/units/internal-ui/library/items";
import { DataTable } from "@/units/internal-ui/parts/DataTable";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import {
  billPath,
  billRowsOf,
  coverageLine,
  TEST_SET,
  type BillRow,
} from "@/units/internal-ui/testset/bills";
import { t } from "@/text/catalogue";

/*
 * `/internal/test-set/labelling` (internal-ui W9 step 1; frontend-components LabellingQueuePage;
 * CN-IU7; S9; code-generation Step 31): the in-set real bills the viewer has not labelled, in one
 * call per 200 rows, `GET test-bills?state=in-set&realOnly=true&ownLabel=missing`. Each row shows
 * the bill ID, its coverage labels and "Other label in: yes or no", never who the other labeller
 * is or any label value (FR16.7). No bill is read until it is opened.
 */
export const QUEUE_QUERY = Object.freeze({
  state: "in-set",
  realOnly: "true",
  ownLabel: "missing",
});

export function LabellingQueuePage({ client = tabClient() }: { readonly client?: ApiClient }) {
  const paged = usePagedRows<BillRow>("GET /test-bills", QUEUE_QUERY, billRowsOf, nextOf, client);
  return (
    <section className="flex flex-col gap-4" data-testid="labelling-queue">
      <h1 className="text-2xl font-semibold">{t("internal.queue.heading")}</h1>
      <p>{t("internal.queue.intro")}</p>
      <LoadState data={paged.first} pagePath={TEST_SET.labelling}>
        {() =>
          paged.rows.length === 0 ? (
            <p data-testid="labelling-queue-empty">{t("internal.queue.none")}</p>
          ) : (
            <>
              <DataTable<BillRow>
                caption={t("internal.queue.caption")}
                rows={paged.rows}
                rowKey={(r) => r.testBillId}
                {...(paged.hasMore ? { onMore: paged.more } : {})}
                loadingMore={paged.loadingMore}
                columns={[
                  { header: t("internal.bills.bill"), cell: (r) => r.testBillId },
                  { header: t("internal.bills.coverage"), cell: (r) => coverageLine(r.coverage) },
                  {
                    header: t("internal.queue.other"),
                    cell: (r) =>
                      r.labelling?.otherSubmitted ? t("internal.yes") : t("internal.no"),
                  },
                  {
                    header: t("internal.queue.open"),
                    cell: (r) => (
                      <InternalLink href={billPath(r.testBillId, "label")} prefetch={false}>
                        {t("internal.bill.label")}
                      </InternalLink>
                    ),
                  },
                ]}
              />
              {paged.moreError ? <ErrorSummary error={paged.moreError} /> : null}
            </>
          )
        }
      </LoadState>
    </section>
  );
}
