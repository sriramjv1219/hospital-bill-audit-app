"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { tabClient, type ApiClient, type CallFailure } from "@/units/internal-ui/api/ApiClient";
import { downloadBlob, type DownloadDeps } from "@/units/internal-ui/csv/download";
import { ActionPanel } from "@/units/internal-ui/parts/ActionPanel";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { StateBadge } from "@/units/internal-ui/parts/StateBadge";
import { StepUpPrompt } from "@/units/internal-ui/parts/StepUpPrompt";
import {
  checkBillIds,
  EXPORT_ID_PATTERN,
  partFileName,
  sizeText,
  STATE_TEXT,
  type ExportViewState,
} from "@/units/internal-ui/quality/exports";
import { useExportState, type PollerDeps } from "@/units/internal-ui/quality/useExportState";
import { useStepUp } from "@/units/internal-ui/stepup/useStepUp";
import { t, tf } from "@/text/catalogue";

/*
 * `/internal/quality/exports` (internal-ui W19; frontend-components ExportPage; S19; NFR1.6;
 * code-generation Step 43), ops only.
 * - "Start an export" (step-up, empty allowlist: the bill list is typed again after a step-up)
 *   takes the reconciled, in-set real bills by ID, one per line, checked in the browser first.
 *   The page's only calls are the three export operations, so the IDs are copied from the test-bill
 *   list rather than picked from it.
 * - The export's state is then read every 10 s while it is building and the page is visible. Each
 *   of the seven states has its own text; part downloads are offered only when "ready".
 * - A part is read as bytes and saved by the browser; part 1 needs a step-up. A step-up leaves the
 *   page, so the export is opened again by its ID ("Open an export"), which the page shows.
 * - Another account's export answers NOT_FOUND: "This export isn't yours or doesn't exist."
 */
export const EXPORTS_PATH = "/internal/quality/exports";
export const START_ACTION = "POST /exports";
export const PART_ACTION = "GET /exports/{exportId}/parts/{n}";

/** The page's words for a refusal of starting an export, where the code's own text would mislead. */
export function startRefusalText(error: CallFailure): string | undefined {
  if (error.code === "ALREADY_IN_FORCE") return t("internal.exports.already");
  if (error.code === "EXPORT_TOO_LARGE" && typeof error.details?.sizeBytes === "number") {
    return tf("internal.exports.too-large", { size: sizeText(error.details.sizeBytes) });
  }
  return undefined;
}

/** The bills a VALIDATION_FAILED refusal named (bounded details: test-bill IDs only). */
export function refusedBills(error: CallFailure | undefined): string[] {
  const list = error?.details?.testBillIds;
  if (!Array.isArray(list)) return [];
  return list.filter((id): id is string => typeof id === "string" && /^tbl_/.test(id)).slice(0, 50);
}

function Parts({
  view,
  client,
  onStepUp,
  onSessionEnded,
  download,
}: {
  readonly view: ExportViewState;
  readonly client: ApiClient;
  readonly onStepUp: () => void;
  readonly onSessionEnded: () => void;
  readonly download: (blob: Blob, name: string) => void;
}) {
  const [sending, setSending] = useState<number | undefined>(undefined);
  const [refused, setRefused] = useState<CallFailure | undefined>(undefined);
  const [saved, setSaved] = useState<readonly number[]>([]);
  const count = view.partCount ?? 0;
  const get = async (n: number) => {
    if (sending !== undefined) return;
    setSending(n);
    setRefused(undefined);
    const answer = await client.call<Blob>(PART_ACTION, {
      params: { exportId: view.exportId, n },
      binary: true,
    });
    setSending(undefined);
    if (answer.ok) {
      download(answer.data, partFileName(n));
      setSaved((s) => [...s, n]);
      return;
    }
    if (answer.kind === "session-ended") {
      onSessionEnded();
      return;
    }
    setRefused(answer);
  };
  return (
    <div className="flex flex-col gap-3" data-testid="export-parts">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
        <dt className="font-medium">{t("internal.exports.size")}</dt>
        <dd>{view.sizeBytes !== undefined ? sizeText(view.sizeBytes) : "—"}</dd>
        <dt className="font-medium">{t("internal.exports.sha")}</dt>
        <dd className="break-all font-mono text-sm" data-testid="export-sha">
          {view.sha256 ?? "—"}
        </dd>
        <dt className="font-medium">{t("internal.exports.expires")}</dt>
        <dd>
          <DateTime value={view.expiresAt} />
        </dd>
      </dl>
      <p>{t("internal.exports.part-one")}</p>
      {refused?.kind === "step-up" ? (
        <StepUpPrompt onConfirm={onStepUp} />
      ) : (
        <ErrorSummary error={refused} />
      )}
      <ul className="flex flex-wrap gap-2">
        {Array.from({ length: count }, (_, i) => i + 1).map((n) => (
          <li key={n}>
            <Button
              variant="secondary"
              onClick={() => void get(n)}
              disabled={sending !== undefined}
              data-testid={`export-part-${n}`}
            >
              {sending === n ? t("internal.sending") : tf("internal.exports.part", { n, count })}
              {saved.includes(n) || view.partsServed.includes(n)
                ? ` ${t("internal.exports.part-saved")}`
                : ""}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ExportStateView({
  exportId,
  client,
  poller,
  onStepUp,
  onSessionEnded,
  download,
}: {
  readonly exportId: string;
  readonly client: ApiClient;
  readonly poller?: PollerDeps;
  readonly onStepUp: () => void;
  readonly onSessionEnded: () => void;
  readonly download: (blob: Blob, name: string) => void;
}) {
  const state = useExportState(exportId, client, poller);
  if (state.error?.kind === "session-ended") return <SessionEnded pagePath={EXPORTS_PATH} />;
  return (
    <section
      className="flex flex-col gap-3 rounded-lg border border-border-input/40 p-4"
      data-testid="export-state"
      aria-live="polite"
    >
      <h2 className="text-lg font-semibold">{tf("internal.exports.export", { id: exportId })}</h2>
      {state.error ? (
        <ErrorSummary
          error={state.error}
          text={(e) => (e.code === "NOT_FOUND" ? t("internal.exports.not-yours") : undefined)}
        />
      ) : !state.view ? (
        <p role="status">{t("common.loading")}</p>
      ) : (
        <>
          <p className="flex flex-wrap items-center gap-2">
            <StateBadge state={state.view.state} />
            <span data-testid="export-state-text">{t(STATE_TEXT[state.view.state])}</span>
          </p>
          <p>{tf("internal.exports.bills", { count: state.view.bills })}</p>
          {state.view.state === "ready" ? (
            <Parts
              view={state.view}
              client={client}
              onStepUp={onStepUp}
              onSessionEnded={onSessionEnded}
              download={download}
            />
          ) : null}
        </>
      )}
    </section>
  );
}

export function ExportPage({
  client = tabClient(),
  navigate,
  poller,
  downloadDeps,
}: {
  readonly client?: ApiClient;
  readonly navigate?: (address: string) => void;
  readonly poller?: PollerDeps;
  readonly downloadDeps?: DownloadDeps;
}) {
  const billsId = useId();
  const openId = useId();
  const start = useStepUp(EXPORTS_PATH, START_ACTION, navigate);
  const part = useStepUp(EXPORTS_PATH, PART_ACTION, navigate);
  const [typed, setTyped] = useState("");
  const [refused, setRefused] = useState<CallFailure | undefined>(undefined);
  const [exportId, setExportId] = useState<string | undefined>(undefined);
  const [opening, setOpening] = useState("");
  const [openProblem, setOpenProblem] = useState<string | undefined>(undefined);
  const [ended, setEnded] = useState(false);
  if (ended) return <SessionEnded pagePath={EXPORTS_PATH} />;
  const selection = checkBillIds(typed);
  const bills = refusedBills(refused);
  const download = (blob: Blob, name: string) => downloadBlob(blob, name, downloadDeps);
  return (
    <section className="flex flex-col gap-6" data-testid="export-page">
      <h1 className="text-2xl font-semibold">{t("internal.exports.heading")}</h1>
      <section
        className="flex flex-col gap-3 rounded-lg border border-border-input/40 p-4"
        data-testid="export-start"
      >
        <h2 className="text-lg font-semibold">{t("internal.exports.start")}</h2>
        <p>{t("internal.exports.holds")}</p>
        <ActionPanel
          testId="export-start-panel"
          label={t("internal.exports.start")}
          {...(start.kept ? { notice: t("internal.exports.again") } : {})}
          disabled={!selection.ok}
          {...(!selection.ok ? { disabledReason: selection.text } : {})}
          beforeSend={() => {
            setRefused(undefined);
            return selection.ok;
          }}
          run={() =>
            client.call(START_ACTION, {
              body: { testBillIds: selection.ok ? selection.testBillIds : [] },
            })
          }
          refusalText={startRefusalText}
          onRefused={setRefused}
          onDone={(answer) => {
            const id = (answer.data as { exportId?: unknown } | undefined)?.exportId;
            if (typeof id === "string" && EXPORT_ID_PATTERN.test(id)) setExportId(id);
          }}
          doneText={t("internal.exports.started")}
          onStepUp={() => start.go({})}
          onSessionEnded={() => setEnded(true)}
        >
          <div className="flex flex-col gap-1">
            <label htmlFor={billsId} className="font-medium">
              {t("internal.exports.bill-ids")}
            </label>
            <p className="text-sm" id={`${billsId}-hint`}>
              {tf("internal.exports.bill-ids-hint", { max: 500 })}
            </p>
            <Textarea
              id={billsId}
              rows={6}
              value={typed}
              aria-describedby={`${billsId}-hint`}
              data-testid="export-bill-ids"
              onChange={(e) => setTyped(e.target.value)}
            />
          </div>
        </ActionPanel>
        {bills.length > 0 ? (
          <div data-testid="export-refused-bills">
            <p>{t("internal.exports.refused-bills")}</p>
            <ul className="list-disc pl-6">
              {bills.map((id) => (
                <li key={id}>{id}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
      <section
        className="flex flex-col gap-3 rounded-lg border border-border-input/40 p-4"
        data-testid="export-open"
      >
        <h2 className="text-lg font-semibold">{t("internal.exports.open")}</h2>
        {part.kept ? <p role="status">{t("internal.exports.open-again")}</p> : null}
        <div className="flex flex-col gap-1">
          <label htmlFor={openId} className="font-medium">
            {t("internal.exports.export-id")}
          </label>
          <Input
            id={openId}
            value={opening}
            data-testid="export-open-id"
            {...(openProblem
              ? { "aria-invalid": true, "aria-describedby": `${openId}-problem` }
              : {})}
            onChange={(e) => setOpening(e.target.value)}
          />
          {openProblem ? (
            <p id={`${openId}-problem`} className="text-sm text-destructive">
              {openProblem}
            </p>
          ) : null}
        </div>
        <div>
          <Button
            variant="secondary"
            onClick={() => {
              const id = opening.trim();
              if (!EXPORT_ID_PATTERN.test(id)) {
                setOpenProblem(t("internal.exports.bad-export-id"));
                return;
              }
              setOpenProblem(undefined);
              setExportId(id);
            }}
          >
            {t("internal.exports.open-button")}
          </Button>
        </div>
      </section>
      {exportId ? (
        <ExportStateView
          key={exportId}
          exportId={exportId}
          client={client}
          {...(poller ? { poller } : {})}
          onStepUp={() => part.go({})}
          onSessionEnded={() => setEnded(true)}
          download={download}
        />
      ) : null}
    </section>
  );
}
