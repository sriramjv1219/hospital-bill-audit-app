"use client";

import { useId, useState } from "react";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { useApiData } from "@/units/internal-ui/api/useApiData";
import { ActionPanel } from "@/units/internal-ui/parts/ActionPanel";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { REASON_MAX, ReasonField } from "@/units/internal-ui/parts/ReasonField";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { StateBadge } from "@/units/internal-ui/parts/StateBadge";
import {
  checkCode,
  checkRowsOf,
  classText,
  stateWord,
  type CheckRow,
} from "@/units/internal-ui/rules/checks";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import { useStepUp } from "@/units/internal-ui/stepup/useStepUp";
import { t, tf } from "@/text/catalogue";

/*
 * `/internal/rules/checks/{checkId}` (internal-ui W5; S1, S2; BR3.1, BR3.2; code-generation Step
 * 20). The check's facts for every role; for `ops`, Shadow or Off with a reason of 1 to 300
 * characters and "Switch now" (`PUT rules/checks/{checkId}/state`, step-up, kept fields `state` and
 * `reason`); for every role, "Make live through promotion". Live is never a switch here.
 */
export const SWITCH_ACTION = "PUT /rules/checks/{checkId}/state";

type Target = "shadow" | "off";

/** The promote page of a check. */
export function promoteAddress(checkId: string): string {
  return `/internal/quality/promote/${checkId}`;
}

function Facts({ row }: { readonly row: CheckRow }) {
  const facts: [string, React.ReactNode][] = [
    [t("internal.field.check"), row.code],
    [t("internal.field.title"), row.title],
    [t("internal.field.class"), classText(row.checkClass)],
    [t("internal.field.state"), <StateBadge key="s" state={row.state} />],
    [t("internal.field.version"), row.libraryVersion],
    [t("internal.field.owner"), row.owner],
    [t("internal.field.review-date"), <DateTime key="r" value={row.reviewDate} dateOnly />],
    [t("internal.field.effective-from"), <DateTime key="e" value={row.effectiveFrom} dateOnly />],
  ];
  return (
    <dl
      className="grid grid-cols-1 sm:grid-cols-[max-content_1fr] gap-x-6 gap-y-2"
      data-testid="check-facts"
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

function SwitchPanel({
  row,
  pagePath,
  client,
  navigate,
  onSwitched,
}: {
  readonly row: CheckRow;
  readonly pagePath: string;
  readonly client: ApiClient;
  readonly navigate?: (address: string) => void;
  readonly onSwitched: () => void;
}) {
  const { kept, go } = useStepUp(pagePath, SWITCH_ACTION, navigate);
  const [edited, setEdited] = useState<{ state?: Target; reason?: string }>({});
  const [ended, setEnded] = useState(false);
  const keptState = kept?.state === "shadow" || kept?.state === "off" ? kept.state : undefined;
  const target = edited.state ?? keptState;
  const reason = edited.reason ?? kept?.reason ?? "";
  const name = useId();
  if (ended) return <SessionEnded pagePath={pagePath} />;
  const trimmed = reason.trim();
  const problem =
    target === undefined
      ? t("internal.check.need-state")
      : trimmed.length < 1 || trimmed.length > REASON_MAX
        ? t("internal.check.need-reason")
        : target === row.state
          ? t("internal.check.already")
          : undefined;
  return (
    <ActionPanel
      testId="check-switch"
      label={t("internal.check.switch-now")}
      disabled={problem !== undefined}
      disabledReason={problem}
      notice={kept ? t("internal.step-up.confirmed") : undefined}
      doneText={() =>
        tf("internal.check.switched", { code: row.code, state: stateWord(target ?? "") })
      }
      run={() =>
        client.call(SWITCH_ACTION, {
          params: { checkId: row.checkId },
          body: { state: target, reason: trimmed },
        })
      }
      onDone={() => {
        setEdited({});
        onSwitched();
      }}
      onStepUp={() => go({ state: target, reason })}
      onSessionEnded={() => setEnded(true)}
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="font-medium">{t("internal.check.switch-to")}</legend>
        {(["shadow", "off"] as const).map((option) => (
          <label key={option} className="flex min-h-11 items-center gap-2">
            <input
              type="radio"
              name={name}
              value={option}
              checked={target === option}
              onChange={() => setEdited((e) => ({ ...e, state: option }))}
              className="size-5"
            />
            {option === "shadow" ? t("internal.check.shadow") : t("internal.check.off")}
          </label>
        ))}
      </fieldset>
      <ReasonField value={reason} onChange={(next) => setEdited((e) => ({ ...e, reason: next }))} />
    </ActionPanel>
  );
}

export function CheckPage({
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
  const data = useApiData<unknown>("GET /rules/checks", { query: { limit: 200 } }, client);
  const canSwitch = roles.includes("ops");
  return (
    <section className="flex flex-col gap-4" data-testid="check-page">
      <h1 className="text-2xl font-semibold">
        {tf("internal.check.heading", { code: checkCode(checkId) })}
      </h1>
      <LoadState data={data} pagePath={pagePath}>
        {(answer) => {
          const row = checkRowsOf(answer).find((r) => r.checkId === checkId);
          if (!row) return <p data-testid="check-missing">{t("internal.check.not-found")}</p>;
          return (
            <>
              <Facts row={row} />
              {canSwitch ? (
                <SwitchPanel
                  row={row}
                  pagePath={pagePath}
                  client={client}
                  {...(navigate ? { navigate } : {})}
                  onSwitched={data.reload}
                />
              ) : (
                <p data-testid="check-admin-view">{t("internal.check.admin-view")}</p>
              )}
              <p>
                <InternalLink href={promoteAddress(row.checkId)} prefetch={false}>
                  {t("internal.check.make-live")}
                </InternalLink>
              </p>
            </>
          );
        }}
      </LoadState>
    </section>
  );
}
