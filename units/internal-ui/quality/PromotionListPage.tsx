"use client";

import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { useApiData } from "@/units/internal-ui/api/useApiData";
import { DataTable } from "@/units/internal-ui/parts/DataTable";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { StateBadge } from "@/units/internal-ui/parts/StateBadge";
import {
  percent,
  promotionsOf,
  toPromotionRow,
  type PromotionRow,
} from "@/units/internal-ui/quality/quality";
import { checkCode } from "@/units/internal-ui/rules/checks";
import { t, tf } from "@/text/catalogue";

/*
 * `/internal/quality/promotions` (internal-ui W17 step 5; frontend-components PromotionListPage;
 * code-generation Step 27): every promotion record, newest first, with its counts, precision, run
 * and since-withdrawn bills. A pending record shows "Being settled" and is read again through
 * `GET promotions/{id}`.
 */
export const PROMOTIONS_PATH = "/internal/quality/promotions";

/** A pending record read again on its own. */
function PendingState({
  promotionId,
  client,
}: {
  readonly promotionId: string;
  readonly client: ApiClient;
}) {
  const again = useApiData<unknown>(
    "GET /promotions/{promotionId}",
    { params: { promotionId } },
    client,
  );
  const row = again.status === "ready" ? toPromotionRow(again.data) : undefined;
  if (!row || row.state === "pending") {
    return <span data-testid="promotion-pending">{t("internal.promotions.pending")}</span>;
  }
  return <StateBadge state={row.state} />;
}

export function PromotionListPage({ client = tabClient() }: { readonly client?: ApiClient }) {
  const data = useApiData<unknown>("GET /promotions", {}, client);
  return (
    <section className="flex flex-col gap-4" data-testid="promotion-list">
      <h1 className="text-2xl font-semibold">{t("internal.promotions.heading")}</h1>
      <LoadState data={data} pagePath={PROMOTIONS_PATH}>
        {(answer) => (
          <DataTable<PromotionRow>
            caption={t("internal.promotions.caption")}
            rows={promotionsOf(answer)}
            rowKey={(r) => r.promotionId}
            columns={[
              { header: t("internal.field.check"), cell: (r) => checkCode(r.checkId) },
              {
                header: t("internal.promotions.requested"),
                cell: (r) => <DateTime value={r.requestedAt} />,
              },
              { header: t("internal.promote.with-error"), cell: (r) => String(r.billsWithError) },
              { header: t("internal.promote.without"), cell: (r) => String(r.billsWithout) },
              {
                header: t("internal.promotions.precision"),
                cell: (r) =>
                  `${percent(r.measuredPrecision)} (${tf("internal.promote.needs", { needed: percent(r.target) })})`,
              },
              {
                header: t("internal.promotions.run"),
                cell: (r) =>
                  r.withdrawnSince > 0
                    ? `${r.accuracyRunId} · ${tf("internal.promotions.counts-kept", { count: r.withdrawnSince })}`
                    : r.accuracyRunId,
              },
              {
                header: t("internal.promotions.state"),
                cell: (r) =>
                  r.state === "pending" ? (
                    <PendingState promotionId={r.promotionId} client={client} />
                  ) : (
                    <StateBadge state={r.state} />
                  ),
              },
            ]}
          />
        )}
      </LoadState>
    </section>
  );
}
