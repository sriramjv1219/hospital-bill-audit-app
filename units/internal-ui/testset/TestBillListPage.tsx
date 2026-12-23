"use client";

import { useId, useState } from "react";
import {
  TEST_BILL_SOURCES,
  TEST_BILL_STATES,
  type TestBillSource,
  type TestBillState,
} from "@/contracts/shared/testSet/testSet";
import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { usePagedRows } from "@/units/internal-ui/api/usePagedRows";
import { nextOf } from "@/units/internal-ui/library/items";
import { DataTable } from "@/units/internal-ui/parts/DataTable";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { StateBadge } from "@/units/internal-ui/parts/StateBadge";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import {
  billPath,
  billRowsOf,
  coverageLine,
  sourceText,
  TEST_SET,
  type BillRow,
} from "@/units/internal-ui/testset/bills";
import { hasText, t } from "@/text/catalogue";

/*
 * `/internal/test-set/bills` (internal-ui frontend-components TestBillListPage; CN-IU7; FR16.1;
 * code-generation Step 31): the bills with source, state and coverage labels, never their content.
 * The state and source filters are sent to the server as query fields, so each page of 200 rows is
 * the filtered rows. Links to a bill are never prefetched (BR1.6).
 */
const SELECT =
  "min-h-11 w-full max-w-sm rounded-lg border border-border-input bg-background px-3 text-foreground";

/** The words of a state, for the filter. */
export function stateText(state: string): string {
  const key = `internal.state.${state}`;
  return hasText(key) ? t(key) : state;
}

/** The query of the chosen filters: unset filters are left out. */
export function billQuery(state: string, source: string): Record<string, string | undefined> {
  return {
    state: (TEST_BILL_STATES as readonly string[]).includes(state) ? state : undefined,
    source: (TEST_BILL_SOURCES as readonly string[]).includes(source) ? source : undefined,
  };
}

export function TestBillListPage({
  canAdd,
  client = tabClient(),
}: {
  /** Ops only may add a bill. */
  readonly canAdd: boolean;
  readonly client?: ApiClient;
}) {
  const stateId = useId();
  const sourceId = useId();
  const [state, setState] = useState<TestBillState | "">("");
  const [source, setSource] = useState<TestBillSource | "">("");
  const paged = usePagedRows<BillRow>(
    "GET /test-bills",
    billQuery(state, source),
    billRowsOf,
    nextOf,
    client,
  );
  return (
    <section className="flex flex-col gap-4" data-testid="test-bill-list">
      <h1 className="text-2xl font-semibold">{t("internal.bills.heading")}</h1>
      <div className="flex flex-wrap gap-4" role="group" aria-label={t("internal.bills.filters")}>
        <div className="flex min-w-0 max-w-full flex-col gap-1">
          <label htmlFor={stateId} className="font-medium">
            {t("internal.field.state")}
          </label>
          <select
            id={stateId}
            className={SELECT}
            value={state}
            onChange={(e) => setState(e.target.value as TestBillState | "")}
          >
            <option value="">{t("internal.bills.any")}</option>
            {TEST_BILL_STATES.map((s) => (
              <option key={s} value={s}>
                {stateText(s)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex min-w-0 max-w-full flex-col gap-1">
          <label htmlFor={sourceId} className="font-medium">
            {t("internal.bills.source")}
          </label>
          <select
            id={sourceId}
            className={SELECT}
            value={source}
            onChange={(e) => setSource(e.target.value as TestBillSource | "")}
          >
            <option value="">{t("internal.bills.any")}</option>
            {TEST_BILL_SOURCES.map((s) => (
              <option key={s} value={s}>
                {sourceText(s)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <LoadState data={paged.first} pagePath={TEST_SET.bills}>
        {() =>
          paged.rows.length === 0 ? (
            <p data-testid="test-bill-list-empty">{t("internal.bills.none")}</p>
          ) : (
            <>
              <DataTable<BillRow>
                caption={t("internal.bills.caption")}
                rows={paged.rows}
                rowKey={(r) => r.testBillId}
                {...(paged.hasMore ? { onMore: paged.more } : {})}
                loadingMore={paged.loadingMore}
                columns={[
                  {
                    header: t("internal.bills.bill"),
                    cell: (r) => (
                      <InternalLink href={billPath(r.testBillId)} prefetch={false}>
                        {r.testBillId}
                      </InternalLink>
                    ),
                  },
                  { header: t("internal.bills.source"), cell: (r) => sourceText(r.source) },
                  {
                    header: t("internal.field.state"),
                    cell: (r) => <StateBadge state={r.state} />,
                  },
                  { header: t("internal.bills.coverage"), cell: (r) => coverageLine(r.coverage) },
                  {
                    header: t("internal.bills.registered"),
                    cell: (r) => <DateTime value={r.registeredAt} dateOnly />,
                  },
                ]}
              />
              {paged.moreError ? <ErrorSummary error={paged.moreError} /> : null}
            </>
          )
        }
      </LoadState>
      {canAdd ? (
        <p>
          <InternalLink href={TEST_SET.newBill} prefetch={false}>
            {t("internal.bills.add")}
          </InternalLink>
        </p>
      ) : null}
    </section>
  );
}
