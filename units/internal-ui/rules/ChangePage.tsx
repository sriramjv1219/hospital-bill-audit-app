"use client";

import { useState } from "react";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { Button } from "@/components/ui/button";
import { tabClient, type ApiClient, type CallFailure } from "@/units/internal-ui/api/ApiClient";
import { useApiData } from "@/units/internal-ui/api/useApiData";
import { ActionPanel } from "@/units/internal-ui/parts/ActionPanel";
import { ConfirmDialog } from "@/units/internal-ui/parts/ConfirmDialog";
import { DataTable } from "@/units/internal-ui/parts/DataTable";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { REASON_MAX, ReasonField } from "@/units/internal-ui/parts/ReasonField";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { StateBadge } from "@/units/internal-ui/parts/StateBadge";
import {
  changeDetailOf,
  missingForApproval,
  sourceLink,
  valueLine,
  type ChangeView,
  type EditSide,
  type EditView,
} from "@/units/internal-ui/rules/changes";
import { useStepUp } from "@/units/internal-ui/stepup/useStepUp";
import { t, tf } from "@/text/catalogue";

/*
 * `/internal/rules/changes/{changeId}` (internal-ui W7; I2; S7, S20; BR3.3, BR3.4, BR3.6; code-
 * generation Step 24). The change with every edit as before → after, 200 edits at a time with
 * "Load more"; Approve (step-up, kept field `selfApprovalReason`) disabled with the missing field
 * named; the self-approval reason when the viewer proposed it; Withdraw for the proposer and ops
 * after a confirmation. No re-run panel in this build (OI-IU1).
 */
export const APPROVE_ACTION = "POST /rules/changes/{changeId}/approve";

/** An edit's operation in words; an unknown one shows as written. */
function operationText(operation: string): string {
  return operation === "add" || operation === "replace" || operation === "end"
    ? t(`internal.op.${operation}`)
    : operation;
}

function Side({ side }: { readonly side: EditSide }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="break-words">{valueLine(side.value)}</span>
      <span className="text-sm">
        {t("internal.field.source")}: {side.source}; {t("internal.field.effective-from")}:{" "}
        <DateTime value={side.effectiveFrom} dateOnly />; {t("internal.field.owner")}: {side.owner};{" "}
        {t("internal.field.review-date")}: <DateTime value={side.reviewDate} dateOnly />
      </span>
    </div>
  );
}

function EditsTable({
  changeId,
  first,
  firstNext,
  client,
}: {
  readonly changeId: string;
  readonly first: readonly EditView[];
  readonly firstNext?: string;
  readonly client: ApiClient;
}) {
  const [more, setMore] = useState<{ edits: readonly EditView[]; next?: string; loaded: boolean }>({
    edits: [],
    loaded: false,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<CallFailure | undefined>(undefined);
  const next = more.loaded ? more.next : firstNext;
  const loadMore = () => {
    if (next === undefined || loading) return;
    setLoading(true);
    setError(undefined);
    void client
      .call<unknown>("GET /rules/changes/{changeId}", {
        params: { changeId },
        query: { after: next, limit: 200 },
      })
      .then((answer) => {
        setLoading(false);
        if (!answer.ok) {
          setError(answer);
          return;
        }
        const page = changeDetailOf(answer.data);
        setMore({
          edits: [...more.edits, ...page.edits],
          loaded: true,
          ...(page.next !== undefined ? { next: page.next } : {}),
        });
      });
  };
  return (
    <>
      <DataTable<EditView>
        caption={t("internal.change.caption")}
        rows={[...first, ...more.edits]}
        rowKey={(e) => String(e.position)}
        {...(next !== undefined ? { onMore: loadMore } : {})}
        loadingMore={loading}
        columns={[
          { header: t("internal.field.item"), cell: (e) => e.targetKey },
          { header: t("internal.field.operation"), cell: (e) => operationText(e.operation) },
          {
            header: t("internal.field.before"),
            cell: (e) =>
              e.before ? (
                <Side side={e.before} />
              ) : e.operation === "add" ? (
                t("internal.new-item")
              ) : (
                ""
              ),
          },
          {
            header: t("internal.field.after"),
            cell: (e) =>
              e.after ? (
                <Side side={e.after} />
              ) : e.endOn ? (
                <span>
                  {t("internal.field.end-on")}: <DateTime value={e.endOn} dateOnly />
                </span>
              ) : (
                ""
              ),
          },
        ]}
      />
      {error ? <ErrorSummary error={error} /> : null}
    </>
  );
}

function ApprovePanel({
  change,
  staffId,
  pagePath,
  client,
  navigate,
  onChanged,
  onApproved,
}: {
  readonly change: ChangeView;
  readonly staffId: string;
  readonly pagePath: string;
  readonly client: ApiClient;
  readonly navigate?: (address: string) => void;
  readonly onChanged: () => void;
  readonly onApproved: (line: string) => void;
}) {
  const { kept, go } = useStepUp(pagePath, APPROVE_ACTION, navigate);
  const [typed, setTyped] = useState<string | undefined>(undefined);
  const [ended, setEnded] = useState(false);
  if (ended) return <SessionEnded pagePath={pagePath} />;
  const own = change.proposedBy === staffId;
  const reason = typed ?? kept?.selfApprovalReason ?? "";
  const trimmed = reason.trim();
  const missing = missingForApproval(change);
  const disabledReason =
    missing.length > 0
      ? tf("internal.change.missing", {
          field: missing.map((m) => t(`internal.change.missing.${m}`)).join(", "),
        })
      : own && (trimmed.length < 1 || trimmed.length > REASON_MAX)
        ? t("internal.change.need-self-reason")
        : undefined;
  return (
    <ActionPanel
      testId="approve-panel"
      label={t("internal.change.approve")}
      disabled={disabledReason !== undefined}
      {...(disabledReason ? { disabledReason } : {})}
      {...(kept ? { notice: t("internal.step-up.confirmed") } : {})}
      run={() =>
        client.call(APPROVE_ACTION, {
          params: { changeId: change.changeId },
          body: own ? { selfApprovalReason: trimmed } : {},
        })
      }
      onDone={(answer) => {
        const version = (answer.data as { ruleLibraryVersion?: unknown } | undefined)
          ?.ruleLibraryVersion;
        onApproved(
          tf("internal.change.approved", { version: typeof version === "string" ? version : "" }),
        );
        onChanged();
      }}
      onRefused={(error) => {
        if (error.code === "NOT_APPROVED") onChanged();
      }}
      onStepUp={() => go(own ? { selfApprovalReason: reason } : {})}
      onSessionEnded={() => setEnded(true)}
    >
      {own ? (
        <>
          <p data-testid="self-approval">{t("internal.change.self")}</p>
          <ReasonField
            label={t("internal.change.self-reason")}
            value={reason}
            onChange={setTyped}
          />
        </>
      ) : null}
    </ActionPanel>
  );
}

function WithdrawPanel({
  change,
  pagePath,
  client,
  onChanged,
}: {
  readonly change: ChangeView;
  readonly pagePath: string;
  readonly client: ApiClient;
  readonly onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<CallFailure | undefined>(undefined);
  const [done, setDone] = useState(false);
  const [ended, setEnded] = useState(false);
  if (ended) return <SessionEnded pagePath={pagePath} />;
  const send = async () => {
    setOpen(false);
    setSending(true);
    setError(undefined);
    const answer = await client.call("POST /rules/changes/{changeId}/withdraw", {
      params: { changeId: change.changeId },
    });
    setSending(false);
    if (answer.ok) {
      setDone(true);
      onChanged();
      return;
    }
    if (answer.kind === "session-ended") {
      setEnded(true);
      return;
    }
    setError(answer);
  };
  return (
    <div className="flex flex-col gap-2" data-testid="withdraw-panel">
      <ErrorSummary error={error} />
      <div>
        <Button variant="destructive" disabled={sending} onClick={() => setOpen(true)}>
          {sending ? t("internal.sending") : t("internal.change.withdraw")}
        </Button>
      </div>
      {done ? <p role="status">{t("internal.change.withdrawn")}</p> : null}
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t("internal.change.withdraw-title")}
        description={t("internal.change.withdraw-body")}
        confirmLabel={t("internal.change.withdraw")}
        onConfirm={() => void send()}
        destructive
      />
    </div>
  );
}

function Facts({ change }: { readonly change: ChangeView }) {
  const link = sourceLink(change.source);
  const facts: [string, React.ReactNode][] = [
    [t("internal.field.proposed-by"), change.proposedBy],
    [t("internal.field.proposed-at"), <DateTime key="p" value={change.proposedAt} />],
    [t("internal.change.status"), <StateBadge key="s" state={change.status} />],
    [t("internal.field.why"), change.why],
    [
      t("internal.field.change-source"),
      link ? (
        <a
          key="l"
          href={link}
          rel="noopener noreferrer"
          target="_blank"
          className="text-primary underline underline-offset-4"
        >
          {change.source}
        </a>
      ) : (
        change.source
      ),
    ],
    [t("internal.field.edits"), String(change.editCount)],
  ];
  return (
    <dl
      className="grid grid-cols-1 sm:grid-cols-[max-content_1fr] gap-x-6 gap-y-2"
      data-testid="change-facts"
    >
      {facts.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="font-medium">{term}</dt>
          <dd className="break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ChangePage({
  changeId,
  pagePath,
  roles,
  staffId,
  client = tabClient(),
  navigate,
}: {
  readonly changeId: string;
  readonly pagePath: string;
  readonly roles: readonly StaffRole[];
  readonly staffId: string;
  readonly client?: ApiClient;
  readonly navigate?: (address: string) => void;
}) {
  const [approvedLine, setApprovedLine] = useState<string | undefined>(undefined);
  const data = useApiData<unknown>(
    "GET /rules/changes/{changeId}",
    { params: { changeId }, query: { limit: 200 } },
    client,
  );
  return (
    <section className="flex flex-col gap-4" data-testid="change-page">
      <h1 className="text-2xl font-semibold">
        {t("internal.change.heading")} {changeId}
      </h1>
      {approvedLine ? (
        <p role="status" data-testid="change-approved">
          {approvedLine}
        </p>
      ) : null}
      <LoadState data={data} pagePath={pagePath}>
        {(answer) => {
          const detail = changeDetailOf(answer);
          const change = detail.change;
          if (!change) return <p data-testid="change-missing">{t("internal.change.not-found")}</p>;
          const open = change.status === "proposed";
          const canWithdraw = open && (change.proposedBy === staffId || roles.includes("ops"));
          return (
            <>
              <Facts change={change} />
              <EditsTable
                key={JSON.stringify(detail.edits.map((e) => e.position))}
                changeId={change.changeId}
                first={detail.edits}
                {...(detail.next !== undefined ? { firstNext: detail.next } : {})}
                client={client}
              />
              {open ? (
                <ApprovePanel
                  change={change}
                  staffId={staffId}
                  pagePath={pagePath}
                  client={client}
                  {...(navigate ? { navigate } : {})}
                  onChanged={data.reload}
                  onApproved={setApprovedLine}
                />
              ) : (
                <p data-testid="change-closed">
                  {tf("internal.change.closed", {
                    state: t(
                      `internal.state.${change.status === "approved" ? "approved" : change.status === "stale" ? "stale" : "withdrawn"}`,
                    ),
                  })}
                </p>
              )}
              {canWithdraw ? (
                <WithdrawPanel
                  change={change}
                  pagePath={pagePath}
                  client={client}
                  onChanged={data.reload}
                />
              ) : null}
            </>
          );
        }}
      </LoadState>
    </section>
  );
}
