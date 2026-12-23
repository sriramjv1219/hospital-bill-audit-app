"use client";

import { useState } from "react";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { useApiData } from "@/units/internal-ui/api/useApiData";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { StateBadge } from "@/units/internal-ui/parts/StateBadge";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import {
  billLinks,
  coverageLine,
  sourceText,
  takesPages,
  toBillRow,
  type BillRow,
} from "@/units/internal-ui/testset/bills";
import { ChunkedUploader } from "@/units/internal-ui/uploads/ChunkedUploader";
import { PageViewer } from "@/units/internal-ui/uploads/PagePicture";
import { t, tf } from "@/text/catalogue";

/*
 * `/internal/test-set/bills/{testBillId}` (internal-ui W11, W12; frontend-components TestBillPage;
 * NFR1.7; code-generation Step 33): the bill's facts, state and pages, the uploader for ops while
 * the bill takes pages, and the links its state and the viewer's roles allow. A bill with no pages
 * is shown as such (D4 item 2): while no residency decision is in force the upload answers
 * REAL_BILLS_NOT_ALLOWED, and the uploader then says why uploads are closed. A synthetic bill's
 * pages stay with the offline runner, so it takes none here.
 */

function Facts({ row }: { readonly row: BillRow }) {
  const facts: [string, React.ReactNode][] = [
    [t("internal.bills.bill"), row.testBillId],
    [t("internal.bills.source"), sourceText(row.source)],
    [t("internal.field.state"), <StateBadge key="s" state={row.state} />],
    [t("internal.bills.coverage"), coverageLine(row.coverage)],
    [t("internal.bills.registered"), <DateTime key="r" value={row.registeredAt} />],
    [
      t("internal.bill.pages"),
      row.pages.length === 0 ? t("internal.bill.no-pages") : row.pages.join(", "),
    ],
  ];
  return (
    <dl
      className="grid grid-cols-1 sm:grid-cols-[max-content_1fr] gap-x-6 gap-y-2"
      data-testid="bill-facts"
    >
      {facts.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="font-medium">{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function BillView({
  row,
  pagePath,
  roles,
  client,
  onUploaded,
}: {
  readonly row: BillRow;
  readonly pagePath: string;
  readonly roles: readonly StaffRole[];
  readonly client: ApiClient;
  readonly onUploaded: () => void;
}) {
  const [shown, setShown] = useState(0);
  const [hashes, setHashes] = useState<Readonly<Record<number, string>>>({});
  const ops = roles.includes("ops");
  const links = billLinks(row, roles);
  const sent = Object.entries(hashes);
  // Pictures are served for bills awaiting the check and in the set only.
  const viewable = row.state === "awaiting-check" || row.state === "in-set";
  return (
    <>
      <Facts row={row} />
      {sent.length > 0 ? (
        <ul data-testid="bill-hashes" className="list-disc pl-5">
          {sent.map(([page, sha]) => (
            <li key={page}>{tf("internal.upload.done", { page, sha })}</li>
          ))}
        </ul>
      ) : null}
      {links.length > 0 ? (
        <ul className="flex flex-wrap gap-4" data-testid="bill-links">
          {links.map((l) => (
            <li key={l.href}>
              <InternalLink href={l.href} prefetch={false}>
                {t(l.text)}
              </InternalLink>
            </li>
          ))}
        </ul>
      ) : null}
      {row.source === "synthetic" ? (
        <p data-testid="bill-synthetic-pages">{t("internal.bill.synthetic-pages")}</p>
      ) : null}
      {viewable && row.pages.length > 0 ? (
        <PageViewer
          source="test-bill"
          testBillId={row.testBillId}
          pages={row.pages}
          shown={shown}
          onShow={setShown}
        />
      ) : null}
      {ops && takesPages(row) ? (
        <ChunkedUploader
          testBillId={row.testBillId}
          pagePath={pagePath}
          taken={row.pages}
          client={client}
          onUploaded={({ pageNumber, sha256 }) => {
            setHashes((h) => ({ ...h, [pageNumber]: sha256 }));
            onUploaded();
          }}
        />
      ) : null}
    </>
  );
}

export function TestBillPage({
  testBillId,
  pagePath,
  roles,
  client = tabClient(),
}: {
  readonly testBillId: string;
  readonly pagePath: string;
  readonly roles: readonly StaffRole[];
  readonly client?: ApiClient;
}) {
  const data = useApiData<unknown>(
    "GET /test-bills/{testBillId}",
    { params: { testBillId } },
    client,
  );
  return (
    <section className="flex flex-col gap-4" data-testid="test-bill-page">
      <h1 className="text-2xl font-semibold">{tf("internal.bill.heading", { id: testBillId })}</h1>
      <LoadState data={data} pagePath={pagePath}>
        {(answer) => {
          const row = toBillRow(answer);
          if (!row) return <p data-testid="bill-unreadable">{t("internal.bill.unreadable")}</p>;
          return (
            <BillView
              row={row}
              pagePath={pagePath}
              roles={roles}
              client={client}
              onUploaded={data.reload}
            />
          );
        }}
      </LoadState>
    </section>
  );
}
