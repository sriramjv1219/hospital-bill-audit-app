"use client";

import { useId, useState } from "react";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { tabClient, type ApiClient, type CallFailure } from "@/units/internal-ui/api/ApiClient";
import { useApiData } from "@/units/internal-ui/api/useApiData";
import { ActionPanel } from "@/units/internal-ui/parts/ActionPanel";
import { DataTable } from "@/units/internal-ui/parts/DataTable";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { percent, runsOf, type RunSummary } from "@/units/internal-ui/quality/quality";
import { t, tf } from "@/text/catalogue";

/*
 * `/internal/quality/runs` (internal-ui W16; frontend-components RunListPage; code-generation Step
 * 26): the imported runs, newest first, with the run date, bill counts (real, synthetic, since
 * withdrawn), the reading accuracy and whether the service was approved; for ops, "Import a run"
 * with the runner's result file of at most 4 MiB, read as JSON in the browser before it is sent.
 * Refusals show their catalogue text and the API's bounded details. The file is never stored.
 */
export const RUNS_PATH = "/internal/quality/runs";

/** The largest result file: 4 MiB (C5; test-set-quality RESULT_FILE_BYTES). */
export const MAX_RUN_FILE_BYTES = 4_194_304;

/** A picked result file, read: the parsed JSON, or why it was refused. */
export type RunFile =
  { readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly text: string };

/** Reads a picked result file: size from `File.size` first, then JSON. */
export async function readRunFile(file: Pick<File, "size" | "text">): Promise<RunFile> {
  if (file.size > MAX_RUN_FILE_BYTES) return { ok: false, text: t("internal.runs.file-too-big") };
  try {
    return { ok: true, body: JSON.parse(await file.text()) as unknown };
  } catch {
    return { ok: false, text: t("internal.runs.not-json") };
  }
}

/** The bounded details of a refusal as lines: numbers and short words only. */
export function detailLines(details: CallFailure["details"]): string[] {
  if (!details) return [];
  return Object.entries(details)
    .filter(
      ([k, v]) =>
        /^[A-Za-z0-9_-]{1,40}$/.test(k) &&
        (typeof v === "number" || (typeof v === "string" && v.length <= 100)),
    )
    .slice(0, 20)
    .map(([k, v]) => `${k}: ${String(v)}`);
}

function ImportPanel({
  client,
  onImported,
}: {
  readonly client: ApiClient;
  readonly onImported: () => void;
}) {
  const id = useId();
  const [file, setFile] = useState<RunFile | undefined>(undefined);
  const [refused, setRefused] = useState<CallFailure | undefined>(undefined);
  const [ended, setEnded] = useState(false);
  if (ended) return <SessionEnded pagePath={RUNS_PATH} />;
  const disabledReason = !file ? t("internal.runs.need-file") : !file.ok ? file.text : undefined;
  const details = detailLines(refused?.details);
  return (
    <section
      className="flex flex-col gap-3 rounded-lg border border-border-input/40 p-4"
      data-testid="run-import"
    >
      <h2 className="text-lg font-semibold">{t("internal.runs.import")}</h2>
      <ActionPanel
        testId="run-import-panel"
        label={t("internal.runs.import")}
        disabled={disabledReason !== undefined}
        {...(disabledReason ? { disabledReason } : {})}
        doneText={t("internal.runs.imported")}
        beforeSend={() => {
          setRefused(undefined);
          return file?.ok === true;
        }}
        run={() => client.call("POST /accuracy-runs", { body: file?.ok ? file.body : undefined })}
        onRefused={setRefused}
        onDone={() => {
          setFile(undefined);
          onImported();
        }}
        onStepUp={() => undefined}
        onSessionEnded={() => setEnded(true)}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor={id} className="font-medium">
            {t("internal.runs.file")}
          </label>
          <input
            id={id}
            type="file"
            accept=".json,application/json"
            className="min-h-11"
            data-testid="run-file"
            onChange={(event) => {
              const picked = event.target.files?.[0];
              setRefused(undefined);
              if (!picked) {
                setFile(undefined);
                return;
              }
              void readRunFile(picked).then(setFile);
            }}
          />
        </div>
      </ActionPanel>
      {details.length > 0 ? (
        <div data-testid="run-import-details">
          <p>{t("internal.runs.details")}</p>
          <ul className="list-disc pl-6">
            {details.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

export function RunListPage({
  roles,
  client = tabClient(),
}: {
  readonly roles: readonly StaffRole[];
  readonly client?: ApiClient;
}) {
  const data = useApiData<unknown>("GET /accuracy-runs", {}, client);
  return (
    <section className="flex flex-col gap-4" data-testid="run-list">
      <h1 className="text-2xl font-semibold">{t("internal.runs.heading")}</h1>
      {roles.includes("ops") ? <ImportPanel client={client} onImported={data.reload} /> : null}
      <LoadState data={data} pagePath={RUNS_PATH}>
        {(answer) => {
          const runs = runsOf(answer);
          if (runs.length === 0) return <p data-testid="runs-none">{t("internal.runs.none")}</p>;
          return (
            <DataTable<RunSummary>
              caption={t("internal.runs.caption")}
              rows={runs}
              rowKey={(r) => r.accuracyRunId}
              columns={[
                { header: t("internal.runs.ran-at"), cell: (r) => <DateTime value={r.ranAt} /> },
                { header: t("internal.runs.bills"), cell: (r) => String(r.bills) },
                { header: t("internal.runs.real"), cell: (r) => String(r.realBills) },
                {
                  header: t("internal.runs.synthetic"),
                  cell: (r) => String(Math.max(0, r.bills - r.realBills)),
                },
                {
                  header: t("internal.runs.withdrawn"),
                  cell: (r) =>
                    r.withdrawnSince > 0
                      ? tf("internal.promotions.counts-kept", { count: r.withdrawnSince })
                      : "0",
                },
                {
                  header: t("internal.runs.accuracy-pdf"),
                  cell: (r) => percent(r.lineAccuracyPdf),
                },
                {
                  header: t("internal.runs.accuracy-photo"),
                  cell: (r) => percent(r.lineAccuracyPhoto),
                },
                {
                  header: t("internal.runs.service"),
                  cell: (r) => (r.serviceApproved ? t("internal.form.yes") : t("internal.form.no")),
                },
              ]}
            />
          );
        }}
      </LoadState>
    </section>
  );
}
