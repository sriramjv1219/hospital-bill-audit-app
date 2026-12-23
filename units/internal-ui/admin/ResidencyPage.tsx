"use client";

import { useId, useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { calendarDate } from "@/contracts/shared/library/dates";
import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { useApiData } from "@/units/internal-ui/api/useApiData";
import { ActionPanel } from "@/units/internal-ui/parts/ActionPanel";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { useStepUp } from "@/units/internal-ui/stepup/useStepUp";
import { t, tf } from "@/text/catalogue";

/*
 * `/internal/admin/residency` (internal-ui W22; frontend-components ResidencyPage; NFR9; code-
 * generation Step 44), ops only: whether a residency decision is in force and its record, and
 * "Record the decision" (step-up) with the founder's decision fields as the API defines them: the
 * date decided, a summary and where the full decision is recorded, each 1 to 500 characters. The
 * step-up allowlist is empty, so the fields are typed again after a step-up. ALREADY_IN_FORCE shows
 * the decision in force. Recording a decision opens real-bill intake, so the page says so first.
 */
export const RESIDENCY_PATH = "/internal/admin/residency";
export const RECORD_ACTION = "POST /residency-decision";

/** The longest summary and record place the API takes. */
export const RESIDENCY_TEXT_MAX = 500;

/** The decision form. */
export interface DecisionForm {
  readonly decidedOn: string;
  readonly summary: string;
  readonly whereRecorded: string;
}

export const EMPTY_DECISION: DecisionForm = Object.freeze({
  decidedOn: "",
  summary: "",
  whereRecorded: "",
});

/** Field problems of the decision form. */
export type DecisionProblems = Partial<Record<keyof DecisionForm, string>>;

/** The form's checks: a real calendar date, not in the future; both texts 1 to 500 characters. */
export function checkDecision(form: DecisionForm, today: string): DecisionProblems {
  const problems: DecisionProblems = {};
  if (!calendarDate.safeParse(form.decidedOn).success) {
    problems.decidedOn = t("internal.residency.need-date");
  } else if (form.decidedOn > today) {
    problems.decidedOn = t("internal.residency.future");
  }
  for (const field of ["summary", "whereRecorded"] as const) {
    const value = form[field].trim();
    if (value === "") problems[field] = t("internal.residency.need-text");
    else if (value.length > RESIDENCY_TEXT_MAX) {
      problems[field] = tf("internal.accounts.too-long", { max: RESIDENCY_TEXT_MAX });
    }
  }
  return problems;
}

/** Today in India as YYYY-MM-DD (the decision date is a calendar date in IST). */
export function istToday(now: number = Date.now()): string {
  return new Date(now + 330 * 60 * 1000).toISOString().slice(0, 10);
}

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const text = (v: unknown) => (typeof v === "string" ? v : "");

/** The decision in force, or undefined when none is. */
export function decisionOf(answer: unknown) {
  const a = record(answer);
  if (a.inForce !== true) return undefined;
  return {
    decidedOn: text(a.decidedOn),
    summary: text(a.summary),
    whereRecorded: text(a.whereRecorded),
    recordedAt: text(a.recordedAt),
  };
}

function Field({
  label,
  problem,
  children,
}: {
  readonly label: string;
  readonly problem?: string;
  readonly children: (id: string, describedBy: string | undefined) => ReactNode;
}) {
  const id = useId();
  const problemId = `${id}-problem`;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {children(id, problem ? problemId : undefined)}
      {problem ? (
        <p id={problemId} className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

export function ResidencyPage({
  client = tabClient(),
  navigate,
  now,
}: {
  readonly client?: ApiClient;
  readonly navigate?: (address: string) => void;
  readonly now?: () => number;
}) {
  const data = useApiData<unknown>("GET /residency-decision", {}, client);
  const stepUp = useStepUp(RESIDENCY_PATH, RECORD_ACTION, navigate);
  const [form, setForm] = useState<DecisionForm>(EMPTY_DECISION);
  const [problems, setProblems] = useState<DecisionProblems>({});
  const [ended, setEnded] = useState(false);
  if (ended) return <SessionEnded pagePath={RESIDENCY_PATH} />;
  const set = (patch: Partial<DecisionForm>) => setForm((f) => ({ ...f, ...patch }));
  const invalid = (field: keyof DecisionForm, describedBy: string | undefined) =>
    problems[field] ? { "aria-invalid": true, "aria-describedby": describedBy } : {};
  return (
    <section className="flex flex-col gap-6" data-testid="residency-page">
      <h1 className="text-2xl font-semibold">{t("internal.residency.heading")}</h1>
      <LoadState data={data} pagePath={RESIDENCY_PATH}>
        {(answer) => {
          const decision = decisionOf(answer);
          if (decision) {
            return (
              <section className="flex flex-col gap-2" data-testid="residency-in-force">
                <p className="font-semibold">{t("internal.residency.in-force")}</p>
                <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
                  <dt className="font-medium">{t("internal.residency.decided-on")}</dt>
                  <dd>
                    <DateTime value={decision.decidedOn} dateOnly />
                  </dd>
                  <dt className="font-medium">{t("internal.residency.summary")}</dt>
                  <dd className="whitespace-pre-wrap">{decision.summary}</dd>
                  <dt className="font-medium">{t("internal.residency.where")}</dt>
                  <dd className="whitespace-pre-wrap">{decision.whereRecorded}</dd>
                  <dt className="font-medium">{t("internal.residency.recorded-at")}</dt>
                  <dd>
                    <DateTime value={decision.recordedAt} />
                  </dd>
                </dl>
              </section>
            );
          }
          return (
            <section
              className="flex flex-col gap-3 rounded-lg border border-border-input/40 p-4"
              data-testid="residency-record"
            >
              <p data-testid="residency-none">{t("internal.residency.none")}</p>
              <h2 className="text-lg font-semibold">{t("internal.residency.record")}</h2>
              <p>{t("internal.residency.opens")}</p>
              <ActionPanel
                testId="residency-panel"
                label={t("internal.residency.record")}
                {...(stepUp.kept ? { notice: t("internal.residency.type-again") } : {})}
                beforeSend={() => {
                  const found = checkDecision(form, istToday(now?.()));
                  setProblems(found);
                  return Object.keys(found).length === 0;
                }}
                run={() =>
                  client.call(RECORD_ACTION, {
                    body: {
                      decidedOn: form.decidedOn,
                      summary: form.summary.trim(),
                      whereRecorded: form.whereRecorded.trim(),
                    },
                  })
                }
                doneText={t("internal.residency.recorded")}
                onDone={() => {
                  setForm(EMPTY_DECISION);
                  data.reload();
                }}
                onRefused={(error) => {
                  if (error.code === "ALREADY_IN_FORCE") data.reload();
                }}
                onStepUp={() => stepUp.go({})}
                onSessionEnded={() => setEnded(true)}
              >
                <Field
                  label={t("internal.residency.decided-on")}
                  {...(problems.decidedOn ? { problem: problems.decidedOn } : {})}
                >
                  {(id, describedBy) => (
                    <Input
                      id={id}
                      type="date"
                      value={form.decidedOn}
                      data-testid="residency-date"
                      onChange={(e) => set({ decidedOn: e.target.value })}
                      {...invalid("decidedOn", describedBy)}
                    />
                  )}
                </Field>
                <Field
                  label={tf("internal.residency.summary-label", { max: RESIDENCY_TEXT_MAX })}
                  {...(problems.summary ? { problem: problems.summary } : {})}
                >
                  {(id, describedBy) => (
                    <Textarea
                      id={id}
                      rows={4}
                      value={form.summary}
                      data-testid="residency-summary"
                      onChange={(e) => set({ summary: e.target.value })}
                      {...invalid("summary", describedBy)}
                    />
                  )}
                </Field>
                <Field
                  label={tf("internal.residency.where-label", { max: RESIDENCY_TEXT_MAX })}
                  {...(problems.whereRecorded ? { problem: problems.whereRecorded } : {})}
                >
                  {(id, describedBy) => (
                    <Textarea
                      id={id}
                      rows={2}
                      value={form.whereRecorded}
                      data-testid="residency-where"
                      onChange={(e) => set({ whereRecorded: e.target.value })}
                      {...invalid("whereRecorded", describedBy)}
                    />
                  )}
                </Field>
              </ActionPanel>
            </section>
          );
        }}
      </LoadState>
    </section>
  );
}
