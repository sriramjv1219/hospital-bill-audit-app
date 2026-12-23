"use client";

import { useState } from "react";
import { TEST_BILL_ID_PATTERN } from "@/contracts/shared/testSet/testSet";
import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { useApiData } from "@/units/internal-ui/api/useApiData";
import { ActionPanel } from "@/units/internal-ui/parts/ActionPanel";
import { ConfirmDialog } from "@/units/internal-ui/parts/ConfirmDialog";
import { DataTable } from "@/units/internal-ui/parts/DataTable";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import {
  checkCoverage,
  EMPTY_COVERAGE,
  type CoverageForm,
  type Problems,
} from "@/units/internal-ui/testset/addBill";
import { billPath, redactionPath, TEST_SET } from "@/units/internal-ui/testset/bills";
import { CoverageFields } from "@/units/internal-ui/testset/CoverageFields";
import { ChunkedUploader } from "@/units/internal-ui/uploads/ChunkedUploader";
import { PageViewer } from "@/units/internal-ui/uploads/PagePicture";
import { t, tf } from "@/text/catalogue";

/*
 * Quarantine and redaction (internal-ui W14; test-set-quality W8, BR2.5, BR2.6; code-generation
 * Step 38), ops only.
 * - `QuarantineListPage`: the beta originals awaiting redaction, by bill ID, arrival date and
 *   delete-by date (7 days). Dates only; never their content.
 * - `RedactionPage`: each original page picture (`GET quarantine/{id}/pages/{page}`); the redacted
 *   pages go through the bill's own upload routes, `test-bills/{id}/uploads` (confirmed against
 *   test-set-quality: `completeRedaction` takes only the bill and its coverage, and `createUpload`
 *   takes pages for a beta bill awaiting redaction); then the bill's real coverage and "Save
 *   redaction" with a confirmation. The original is then deleted and the bill awaits the check.
 *   The page count comes from `GET quarantine`, a read the screen inventory does not name.
 */

/** One quarantined bill as the list shows it. */
export interface QuarantineRow {
  readonly testBillId: string;
  readonly pageCount: number;
  readonly storedAt: string;
  readonly deleteBy: string;
}

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** The rows of `GET quarantine`, field by field. */
export function quarantineRowsOf(answer: unknown): QuarantineRow[] {
  const list = record(answer).bills;
  if (!Array.isArray(list)) return [];
  return list
    .map(record)
    .filter(
      (b) =>
        typeof b.testBillId === "string" &&
        TEST_BILL_ID_PATTERN.test(b.testBillId) &&
        Number.isInteger(b.pageCount) &&
        (b.pageCount as number) >= 0 &&
        (b.pageCount as number) <= 60 &&
        typeof b.storedAt === "string" &&
        typeof b.deleteBy === "string",
    )
    .map((b) => ({
      testBillId: b.testBillId as string,
      pageCount: b.pageCount as number,
      storedAt: b.storedAt as string,
      deleteBy: b.deleteBy as string,
    }));
}

export function QuarantineListPage({ client = tabClient() }: { readonly client?: ApiClient }) {
  const data = useApiData<unknown>("GET /quarantine", {}, client);
  return (
    <section className="flex flex-col gap-4" data-testid="quarantine-list">
      <h1 className="text-2xl font-semibold">{t("internal.quarantine.heading")}</h1>
      <p>{t("internal.quarantine.intro")}</p>
      <LoadState data={data} pagePath={TEST_SET.quarantine}>
        {(answer) => {
          const rows = quarantineRowsOf(answer);
          if (rows.length === 0) {
            return <p data-testid="quarantine-empty">{t("internal.quarantine.none")}</p>;
          }
          return (
            <DataTable<QuarantineRow>
              caption={t("internal.quarantine.caption")}
              rows={rows}
              rowKey={(r) => r.testBillId}
              columns={[
                {
                  header: t("internal.bills.bill"),
                  cell: (r) => (
                    <InternalLink href={redactionPath(r.testBillId)} prefetch={false}>
                      {r.testBillId}
                    </InternalLink>
                  ),
                },
                {
                  header: t("internal.quarantine.arrived"),
                  cell: (r) => <DateTime value={r.storedAt} dateOnly />,
                },
                {
                  header: t("internal.quarantine.delete-by"),
                  cell: (r) => <DateTime value={r.deleteBy} dateOnly />,
                },
              ]}
            />
          );
        }}
      </LoadState>
    </section>
  );
}

function Redaction({
  row,
  pagePath,
  client,
}: {
  readonly row: QuarantineRow;
  readonly pagePath: string;
  readonly client: ApiClient;
}) {
  const [shown, setShown] = useState(0);
  const [uploaded, setUploaded] = useState<Readonly<Record<number, string>>>({});
  const [coverage, setCoverage] = useState<CoverageForm>(EMPTY_COVERAGE);
  const [problems, setProblems] = useState<Problems>({});
  const [confirmed, setConfirmed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [saved, setSaved] = useState(false);
  const [ended, setEnded] = useState(false);
  if (ended) return <SessionEnded pagePath={pagePath} />;
  const originals = Array.from({ length: row.pageCount }, (_, i) => i + 1);
  const sent = Object.keys(uploaded)
    .map(Number)
    .sort((a, b) => a - b);
  const checked = checkCoverage(coverage);
  const disabledReason = sent.length === 0 ? t("internal.redact.need-pages") : undefined;
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{t("internal.redact.originals")}</h2>
        <PageViewer
          source="quarantine"
          testBillId={row.testBillId}
          pages={originals}
          shown={shown}
          onShow={setShown}
        />
      </section>
      <ChunkedUploader
        testBillId={row.testBillId}
        pagePath={pagePath}
        taken={sent}
        client={client}
        onUploaded={({ pageNumber, sha256 }) =>
          setUploaded((u) => ({ ...u, [pageNumber]: sha256 }))
        }
      />
      {sent.length > 0 ? (
        <ul data-testid="redact-uploaded" className="list-disc pl-5">
          {sent.map((page) => (
            <li key={page}>{tf("internal.upload.done", { page, sha: uploaded[page]! })}</li>
          ))}
        </ul>
      ) : null}
      {saved ? (
        <div role="status" data-testid="redact-saved" className="flex flex-col gap-1">
          <p>{t("internal.redact.saved")}</p>
          <p>
            <InternalLink href={billPath(row.testBillId)} prefetch={false}>
              {t("internal.redact.open-bill")}
            </InternalLink>
          </p>
        </div>
      ) : (
        <ActionPanel
          testId="redact-save"
          label={t("internal.redact.save")}
          disabled={disabledReason !== undefined}
          {...(disabledReason ? { disabledReason } : {})}
          notice={confirmed ? t("internal.redact.confirmed") : undefined}
          beforeSend={() => {
            setProblems(checked.problems);
            if (!checked.coverage) return false;
            if (!confirmed) {
              setConfirming(true);
              return false;
            }
            return true;
          }}
          run={() =>
            client.call("POST /quarantine/{testBillId}/redaction", {
              params: { testBillId: row.testBillId },
              body: { coverage: checked.coverage },
            })
          }
          onDone={() => setSaved(true)}
          onRefused={() => setConfirmed(false)}
          onStepUp={() => undefined}
          onSessionEnded={() => setEnded(true)}
        >
          <CoverageFields value={coverage} onChange={setCoverage} problems={problems} />
        </ActionPanel>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("internal.redact.confirm-title")}
        description={t("internal.redact.confirm-body")}
        confirmLabel={t("internal.redact.confirm")}
        destructive
        onConfirm={() => {
          setConfirming(false);
          setConfirmed(true);
        }}
      />
    </div>
  );
}

export function RedactionPage({
  testBillId,
  pagePath,
  client = tabClient(),
}: {
  readonly testBillId: string;
  readonly pagePath: string;
  readonly client?: ApiClient;
}) {
  const data = useApiData<unknown>("GET /quarantine", {}, client);
  return (
    <section className="flex flex-col gap-4" data-testid="redaction-page">
      <h1 className="text-2xl font-semibold">
        {tf("internal.redact.heading", { id: testBillId })}
      </h1>
      <LoadState data={data} pagePath={pagePath}>
        {(answer) => {
          const row = quarantineRowsOf(answer).find((r) => r.testBillId === testBillId);
          if (!row) return <p data-testid="redact-missing">{t("internal.redact.missing")}</p>;
          return <Redaction row={row} pagePath={pagePath} client={client} />;
        }}
      </LoadState>
    </section>
  );
}
