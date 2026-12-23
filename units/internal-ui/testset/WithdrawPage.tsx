"use client";

import { useId, useState } from "react";
import { REFERENCE_CODE_PATTERN } from "@/contracts/shared/testSet/testSet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { tabClient, type ApiClient, type CallFailure } from "@/units/internal-ui/api/ApiClient";
import { ActionPanel } from "@/units/internal-ui/parts/ActionPanel";
import { ConfirmDialog } from "@/units/internal-ui/parts/ConfirmDialog";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import { useStepUp } from "@/units/internal-ui/stepup/useStepUp";
import { TEST_SET } from "@/units/internal-ui/testset/bills";
import { t, tf } from "@/text/catalogue";

/*
 * The withdrawal pages (internal-ui W13; I4; FR16.9; BR4.5; code-generation Step 37), ops only.
 * - `WithdrawPage` (`/internal/test-set/bills/{testBillId}/withdraw`): what will be deleted, the
 *   contributor's reference code when the request is theirs (optional), a confirmation, then
 *   `POST …/withdrawal`. On 202: "Bill <id> was deleted. This is recorded in the access log."
 * - `WithdrawByCodePage` (`/internal/test-set/withdrawals`): the code, then `POST withdrawals`, which
 *   withdraws every bill of that consent and needs a fresh second factor. The step-up keeps nothing
 *   (an empty allowlist): the code is never kept in the browser (BR2.3) and is typed again.
 */

/** One withdrawal as the API answers it. */
export interface WithdrawalView {
  readonly testBillId: string;
  readonly backupExpiresAt: string;
}

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** One withdrawal answer, field by field. */
export function withdrawalOf(raw: unknown): WithdrawalView | undefined {
  const w = record(raw);
  return typeof w.testBillId === "string" && typeof w.backupExpiresAt === "string"
    ? { testBillId: w.testBillId, backupExpiresAt: w.backupExpiresAt }
    : undefined;
}

/** True for an empty code (none given) or a well-formed one. */
export function codeProblem(code: string, required: boolean): boolean {
  const c = code.trim();
  if (c === "") return required;
  return !REFERENCE_CODE_PATTERN.test(c);
}

function Done({ withdrawal }: { readonly withdrawal: WithdrawalView }) {
  return (
    <div role="status" data-testid="withdraw-done" className="flex flex-col gap-1">
      <p>{tf("internal.withdraw.done", { id: withdrawal.testBillId })}</p>
      <p>
        {t("internal.withdraw.backups")} <DateTime value={withdrawal.backupExpiresAt} dateOnly />
      </p>
    </div>
  );
}

export function WithdrawPage({
  testBillId,
  pagePath,
  client = tabClient(),
}: {
  readonly testBillId: string;
  readonly pagePath: string;
  readonly client?: ApiClient;
}) {
  const codeId = useId();
  const [code, setCode] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<CallFailure | undefined>(undefined);
  const [done, setDone] = useState<WithdrawalView | undefined>(undefined);
  const [ended, setEnded] = useState(false);
  if (ended) return <SessionEnded pagePath={pagePath} />;
  const badCode = codeProblem(code, false);

  const send = async () => {
    setSending(true);
    setError(undefined);
    const trimmed = code.trim();
    const answer = await client.call("POST /test-bills/{testBillId}/withdrawal", {
      params: { testBillId },
      body: trimmed === "" ? {} : { referenceCode: trimmed },
    });
    setSending(false);
    if (answer.ok) {
      setDone(withdrawalOf(answer.data) ?? { testBillId, backupExpiresAt: "" });
      setCode("");
    } else if (answer.kind === "session-ended") setEnded(true);
    else setError(answer);
  };

  return (
    <section className="flex flex-col gap-4" data-testid="withdraw-page">
      <h1 className="text-2xl font-semibold">
        {tf("internal.withdraw.heading", { id: testBillId })}
      </h1>
      {done ? (
        <Done withdrawal={done} />
      ) : (
        <>
          <p>{t("internal.withdraw.intro")}</p>
          <ul className="list-disc pl-5" data-testid="withdraw-list">
            <li>{t("internal.withdraw.pages")}</li>
            <li>{t("internal.withdraw.labels")}</li>
            <li>{t("internal.withdraw.answer-key")}</li>
            <li>{t("internal.withdraw.runs")}</li>
            <li>{t("internal.withdraw.backup-note")}</li>
          </ul>
          <div className="flex flex-col gap-1">
            <label htmlFor={codeId} className="font-medium">
              {t("internal.withdraw.code-optional")}
            </label>
            <p id={`${codeId}-hint`} className="text-sm text-muted-foreground">
              {t("internal.withdraw.code-hint")}
            </p>
            <Input
              id={codeId}
              className="max-w-xs"
              maxLength={16}
              value={code}
              aria-describedby={`${codeId}-hint`}
              aria-invalid={badCode || undefined}
              onChange={(e) => setCode(e.target.value)}
            />
            {badCode ? (
              <p className="text-sm font-medium text-destructive">
                {t("internal.add.reference-code")}
              </p>
            ) : null}
          </div>
          <ErrorSummary error={error} />
          <div>
            <Button
              variant="destructive"
              disabled={sending || badCode}
              onClick={() => setConfirming(true)}
            >
              {sending ? t("internal.sending") : t("internal.withdraw.send")}
            </Button>
          </div>
          <ConfirmDialog
            open={confirming}
            onOpenChange={setConfirming}
            title={t("internal.withdraw.confirm-title")}
            description={t("internal.withdraw.confirm-body")}
            confirmLabel={t("internal.withdraw.send")}
            destructive
            onConfirm={() => {
              setConfirming(false);
              void send();
            }}
          />
        </>
      )}
      <p>
        <InternalLink href={TEST_SET.bills} prefetch={false}>
          {t("internal.add.back")}
        </InternalLink>
      </p>
    </section>
  );
}

/** The step-up action of the by-code withdrawal; it keeps no field (KEPT_FIELDS has no row). */
export const WITHDRAW_BY_CODE_ACTION = "POST /withdrawals";

export function WithdrawByCodePage({
  client = tabClient(),
  navigate,
}: {
  readonly client?: ApiClient;
  readonly navigate?: (address: string) => void;
}) {
  const codeId = useId();
  const { kept, go } = useStepUp(TEST_SET.withdrawals, WITHDRAW_BY_CODE_ACTION, navigate);
  const [code, setCode] = useState("");
  const [done, setDone] = useState<readonly WithdrawalView[] | undefined>(undefined);
  const [ended, setEnded] = useState(false);
  if (ended) return <SessionEnded pagePath={TEST_SET.withdrawals} />;
  const bad = codeProblem(code, true);
  return (
    <section className="flex flex-col gap-4" data-testid="withdraw-by-code">
      <h1 className="text-2xl font-semibold">{t("internal.withdrawals.heading")}</h1>
      <p>{t("internal.withdrawals.intro")}</p>
      <ActionPanel
        testId="withdraw-code"
        label={t("internal.withdrawals.send")}
        variant="destructive"
        disabled={bad}
        disabledReason={t("internal.add.reference-code")}
        notice={kept !== undefined ? t("internal.withdrawals.retype") : undefined}
        run={() => client.call("POST /withdrawals", { body: { referenceCode: code.trim() } })}
        doneText={t("internal.withdrawals.done")}
        onDone={(answer) => {
          const list = record(answer.data).withdrawals;
          setDone(
            (Array.isArray(list) ? list : [])
              .map(withdrawalOf)
              .filter((w): w is WithdrawalView => w !== undefined),
          );
          setCode("");
        }}
        onStepUp={() => go({})}
        onSessionEnded={() => setEnded(true)}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor={codeId} className="font-medium">
            {t("internal.withdrawals.code")}
          </label>
          <p id={`${codeId}-hint`} className="text-sm text-muted-foreground">
            {t("internal.withdraw.code-hint")}
          </p>
          <Input
            id={codeId}
            className="max-w-xs"
            maxLength={16}
            value={code}
            aria-describedby={`${codeId}-hint`}
            onChange={(e) => setCode(e.target.value)}
          />
        </div>
      </ActionPanel>
      {done ? (
        <ul data-testid="withdrawals-done" className="list-disc pl-5">
          {done.map((w) => (
            <li key={w.testBillId}>
              {tf("internal.withdraw.done", { id: w.testBillId })} {t("internal.withdraw.backups")}{" "}
              <DateTime value={w.backupExpiresAt} dateOnly />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
