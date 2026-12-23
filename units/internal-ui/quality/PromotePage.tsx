"use client";

import { useId, useState } from "react";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { tabClient, type ApiClient, type CallFailure } from "@/units/internal-ui/api/ApiClient";
import { useApiData } from "@/units/internal-ui/api/useApiData";
import { ActionPanel } from "@/units/internal-ui/parts/ActionPanel";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import {
  disabledReasons,
  figuresOf,
  gateRows,
  percent,
  runsOf,
  shortfallLines,
  MIN_WITH_ERROR,
  MIN_WITHOUT,
  type RunSummary,
} from "@/units/internal-ui/quality/quality";
import { ThresholdRow } from "@/units/internal-ui/quality/ThresholdRow";
import {
  checkCode,
  checkRowsOf,
  classText,
  stateWord,
  type CheckRow,
} from "@/units/internal-ui/rules/checks";
import { useStepUp } from "@/units/internal-ui/stepup/useStepUp";
import { t, tf } from "@/text/catalogue";

/*
 * `/internal/quality/promote/{checkId}` (internal-ui W17; I3; S10, S11; BR5.1; code-generation Step
 * 27). The check (ID, title, class, state), a picker of the imported runs that measured checks
 * (newest first), and the three gate rows of the chosen run. "Make live" is shown to ops only and
 * enabled only when all three rows pass; otherwise the reason is in text. It sends `POST
 * promotions` (step-up, nothing kept). A `PROMOTION_GATE_FAILED` refusal lists its shortfalls.
 */
export const PROMOTE_ACTION = "POST /promotions";

function Gate({
  check,
  run,
  canPromote,
  pagePath,
  client,
  navigate,
}: {
  readonly check: CheckRow;
  readonly run: RunSummary;
  readonly canPromote: boolean;
  readonly pagePath: string;
  readonly client: ApiClient;
  readonly navigate?: (address: string) => void;
}) {
  const detail = useApiData<unknown>(
    "GET /accuracy-runs/{runId}",
    { params: { runId: run.accuracyRunId } },
    client,
  );
  const { kept, go } = useStepUp(pagePath, PROMOTE_ACTION, navigate);
  const [refused, setRefused] = useState<CallFailure | undefined>(undefined);
  const [ended, setEnded] = useState(false);
  if (ended) return <SessionEnded pagePath={pagePath} />;
  return (
    <LoadState data={detail} pagePath={pagePath}>
      {(answer) => {
        const figures = figuresOf(answer, check.checkId);
        if (!figures)
          return <p data-testid="promote-not-measured">{t("internal.promote.not-measured-run")}</p>;
        const rows = gateRows(figures, check.checkClass);
        const live = check.state === "live";
        const reason = live ? t("internal.promote.already-live") : disabledReasons(rows);
        const shortfalls =
          refused?.code === "PROMOTION_GATE_FAILED" ? shortfallLines(refused.details) : [];
        return (
          <div className="flex flex-col gap-4">
            <h2 className="text-lg font-semibold">
              {t("internal.promote.measured-of")} <DateTime value={run.ranAt} dateOnly />
            </h2>
            <dl
              className="grid grid-cols-1 sm:grid-cols-[max-content_1fr] gap-x-6 gap-y-2"
              data-testid="gate-rows"
            >
              <ThresholdRow
                label={t("internal.promote.with-error")}
                value={String(rows.withError.value)}
                needed={String(MIN_WITH_ERROR)}
                pass={rows.withError.pass}
              />
              <ThresholdRow
                label={t("internal.promote.without")}
                value={String(rows.without.value)}
                needed={String(MIN_WITHOUT)}
                pass={rows.without.pass}
              />
              <ThresholdRow
                label={t("internal.promote.precision")}
                value={percent(rows.precision.value)}
                needed={percent(rows.precision.target).replace(".0%", "%")}
                pass={rows.precision.pass}
              />
            </dl>
            {run.withdrawnSince > 0 ? (
              <p data-testid="promote-withdrawn">
                {tf("internal.promotions.counts-kept", { count: run.withdrawnSince })}
              </p>
            ) : null}
            {canPromote ? (
              <ActionPanel
                testId="promote-panel"
                label={t("internal.promote.make-live")}
                disabled={reason !== undefined}
                {...(reason ? { disabledReason: reason } : {})}
                {...(kept ? { notice: t("internal.step-up.confirmed") } : {})}
                doneText={(done) =>
                  tf("internal.promote.done", {
                    code: check.code,
                    id: String(
                      (done.data as { promotionId?: unknown } | undefined)?.promotionId ?? "",
                    ),
                  })
                }
                run={() =>
                  client.call(PROMOTE_ACTION, {
                    body: { checkId: check.checkId, accuracyRunId: run.accuracyRunId },
                  })
                }
                beforeSend={() => {
                  setRefused(undefined);
                  return true;
                }}
                onRefused={setRefused}
                onStepUp={() => go({})}
                onSessionEnded={() => setEnded(true)}
              />
            ) : (
              <p data-testid="promote-not-ops">{t("internal.promote.not-ops")}</p>
            )}
            {shortfalls.length > 0 ? (
              <div data-testid="promote-shortfalls">
                <p>{t("internal.promote.shortfalls")}</p>
                <ul className="list-disc pl-6">
                  {shortfalls.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        );
      }}
    </LoadState>
  );
}

function RunPicker({
  check,
  runs,
  canPromote,
  pagePath,
  client,
  navigate,
}: {
  readonly check: CheckRow;
  readonly runs: readonly RunSummary[];
  readonly canPromote: boolean;
  readonly pagePath: string;
  readonly client: ApiClient;
  readonly navigate?: (address: string) => void;
}) {
  const id = useId();
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  if (runs.length === 0) return <p data-testid="promote-no-run">{t("internal.promote.no-run")}</p>;
  const run = runs.find((r) => r.accuracyRunId === chosen) ?? runs[0]!;
  return (
    <>
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="font-medium">
          {t("internal.promote.run")}
        </label>
        <select
          id={id}
          value={run.accuracyRunId}
          onChange={(e) => setChosen(e.target.value)}
          className="min-h-11 w-full max-w-md rounded-lg border border-border-input bg-background px-3"
        >
          {runs.map((r) => (
            <option key={r.accuracyRunId} value={r.accuracyRunId}>
              {`${r.ranAt.slice(0, 10)} · ${r.accuracyRunId}`}
            </option>
          ))}
        </select>
      </div>
      <Gate
        key={run.accuracyRunId}
        check={check}
        run={run}
        canPromote={canPromote}
        pagePath={pagePath}
        client={client}
        {...(navigate ? { navigate } : {})}
      />
    </>
  );
}

export function PromotePage({
  checkId,
  pagePath,
  roles,
  client = tabClient(),
  navigate,
}: {
  readonly checkId: string;
  readonly pagePath: string;
  readonly roles: readonly StaffRole[];
  readonly client?: ApiClient;
  readonly navigate?: (address: string) => void;
}) {
  const checks = useApiData<unknown>("GET /rules/checks", { query: { limit: 200 } }, client);
  const runs = useApiData<unknown>("GET /accuracy-runs", {}, client);
  const canPromote = roles.includes("ops");
  return (
    <section className="flex flex-col gap-4" data-testid="promote-page">
      <h1 className="text-2xl font-semibold">
        {tf("internal.promote.heading", { code: checkCode(checkId) })}
      </h1>
      <LoadState data={checks} pagePath={pagePath}>
        {(checkAnswer) => {
          const check = checkRowsOf(checkAnswer).find((r) => r.checkId === checkId);
          if (!check) return <p data-testid="check-missing">{t("internal.check.not-found")}</p>;
          return (
            <>
              <p data-testid="promote-check">
                {tf("internal.promote.check-line", {
                  code: check.code,
                  title: check.title,
                  class: classText(check.checkClass),
                  state: stateWord(check.state),
                })}
              </p>
              <LoadState data={runs} pagePath={pagePath}>
                {(runAnswer) => (
                  <RunPicker
                    check={check}
                    runs={runsOf(runAnswer).filter((r) => r.checksMeasured > 0)}
                    canPromote={canPromote}
                    pagePath={pagePath}
                    client={client}
                    {...(navigate ? { navigate } : {})}
                  />
                )}
              </LoadState>
            </>
          );
        }}
      </LoadState>
    </section>
  );
}
