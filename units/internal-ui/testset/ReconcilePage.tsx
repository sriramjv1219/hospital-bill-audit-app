"use client";

import { useId, useState } from "react";
import {
  PUBLIC_SOURCE_MAX,
  SETTLEMENT_REASON_MAX,
  SETTLEMENT_VALUE_MAX,
  type SettlementResolution,
} from "@/contracts/shared/testSet/testSet";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { useApiData } from "@/units/internal-ui/api/useApiData";
import { ActionPanel } from "@/units/internal-ui/parts/ActionPanel";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { t, tf, type TextKey } from "@/text/catalogue";

/*
 * `/internal/test-set/bills/{testBillId}/reconcile` (internal-ui W10; frontend-components
 * ReconcilePage; FR16.5; code-generation Step 36). Each difference between the two labels, with
 * both values side by side; for each, first label, second label or a new value, a reason, and a
 * public source where used. "Save reconciliation" is disabled until every difference is settled
 * and the overall reason is given; LABELS_INCOMPLETE and ALREADY_RECONCILED show their catalogue
 * text. The labels read (`GET …/labels`) names who submitted each label and when.
 */

/** One difference as the page reads it. */
export interface Difference {
  readonly differenceKey: string;
  readonly kind: string;
  readonly first?: string;
  readonly second?: string;
}

/** One settlement as typed. */
export interface SettlementForm {
  readonly resolution: SettlementResolution | "";
  readonly value: string;
  readonly reason: string;
  readonly publicSourceRef: string;
}

const EMPTY: SettlementForm = { resolution: "", value: "", reason: "", publicSourceRef: "" };

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** The differences of `GET …/differences`, field by field. */
export function differencesOf(answer: unknown): Difference[] {
  const list = record(answer).differences;
  if (!Array.isArray(list)) return [];
  return list
    .map(record)
    .filter((d) => typeof d.differenceKey === "string" && typeof d.kind === "string")
    .map((d) => ({
      differenceKey: d.differenceKey as string,
      kind: d.kind as string,
      ...(typeof d.first === "string" ? { first: d.first } : {}),
      ...(typeof d.second === "string" ? { second: d.second } : {}),
    }));
}

/** Who submitted each label and when, from `GET …/labels`. */
export function labellersOf(answer: unknown): { labeller: string; submittedAt: string }[] {
  const list = record(answer).labels;
  if (!Array.isArray(list)) return [];
  return list
    .map(record)
    .filter((l) => typeof l.labeller === "string" && typeof l.submittedAt === "string")
    .map((l) => ({ labeller: l.labeller as string, submittedAt: l.submittedAt as string }));
}

/** The problem of one settlement, or undefined when it is settled. */
export function settlementProblem(s: SettlementForm): TextKey | undefined {
  if (s.resolution === "") return "internal.reconcile.need-choice";
  if (
    s.resolution === "new-value" &&
    (s.value.trim() === "" || s.value.length > SETTLEMENT_VALUE_MAX)
  ) {
    return "internal.reconcile.need-value";
  }
  if (s.reason.trim() === "" || s.reason.length > SETTLEMENT_REASON_MAX) {
    return "internal.reconcile.need-reason";
  }
  if (s.publicSourceRef.length > PUBLIC_SOURCE_MAX) return "internal.reconcile.source-long";
  return undefined;
}

/** The `POST …/reconciliation` body. */
export function reconcileBody(
  differences: readonly Difference[],
  forms: Readonly<Record<string, SettlementForm>>,
  reason: string,
) {
  return {
    resolution: {
      settlements: differences.map((d) => {
        const s = forms[d.differenceKey] ?? EMPTY;
        return {
          differenceKey: d.differenceKey,
          resolution: s.resolution,
          ...(s.resolution === "new-value" ? { value: s.value.trim() } : {}),
          reason: s.reason.trim(),
          ...(s.publicSourceRef.trim() !== "" ? { publicSourceRef: s.publicSourceRef.trim() } : {}),
        };
      }),
    },
    reason: reason.trim(),
  };
}

const KIND_TEXT: Readonly<Record<string, TextKey>> = {
  cell: "internal.reconcile.kind.cell",
  "page-line": "internal.reconcile.kind.page-line",
  "labelled-bill": "internal.reconcile.kind.labelled-bill",
  issue: "internal.reconcile.kind.issue",
};

function DifferenceRow({
  difference,
  form,
  onChange,
}: {
  readonly difference: Difference;
  readonly form: SettlementForm;
  readonly onChange: (next: SettlementForm) => void;
}) {
  const base = useId();
  const set = <K extends keyof SettlementForm>(key: K, value: SettlementForm[K]) =>
    onChange({ ...form, [key]: value });
  const kind = KIND_TEXT[difference.kind];
  const options: [SettlementResolution, TextKey][] = [
    ["first-label", "internal.reconcile.first"],
    ["second-label", "internal.reconcile.second"],
    ["new-value", "internal.reconcile.new"],
  ];
  return (
    <li
      className="flex flex-col gap-3 rounded-lg border border-border p-4"
      data-testid="difference"
    >
      <p className="font-medium">
        {kind ? t(kind) : difference.kind}: <code>{difference.differenceKey}</code>
      </p>
      <dl className="grid gap-2 md:grid-cols-2">
        <div>
          <dt className="text-sm font-medium">{t("internal.reconcile.first")}</dt>
          <dd className="break-words">{difference.first ?? t("internal.reconcile.absent")}</dd>
        </div>
        <div>
          <dt className="text-sm font-medium">{t("internal.reconcile.second")}</dt>
          <dd className="break-words">{difference.second ?? t("internal.reconcile.absent")}</dd>
        </div>
      </dl>
      <fieldset className="flex flex-wrap gap-4">
        <legend className="text-sm font-medium">{t("internal.reconcile.settle")}</legend>
        {options.map(([value, text]) => (
          <label key={value} className="flex min-h-11 items-center gap-2">
            <input
              type="radio"
              name={`${base}-resolution`}
              value={value}
              className="size-5"
              checked={form.resolution === value}
              onChange={() => set("resolution", value)}
            />
            {t(text)}
          </label>
        ))}
      </fieldset>
      {form.resolution === "new-value" ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${base}-value`} className="text-sm font-medium">
            {t("internal.reconcile.value")}
          </label>
          <Textarea
            id={`${base}-value`}
            maxLength={SETTLEMENT_VALUE_MAX}
            value={form.value}
            onChange={(e) => set("value", e.target.value)}
          />
        </div>
      ) : null}
      <div className="flex flex-col gap-1">
        <label htmlFor={`${base}-reason`} className="text-sm font-medium">
          {t("internal.reconcile.reason")}
        </label>
        <Input
          id={`${base}-reason`}
          maxLength={SETTLEMENT_REASON_MAX}
          value={form.reason}
          onChange={(e) => set("reason", e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${base}-source`} className="text-sm font-medium">
          {t("internal.reconcile.source")}
        </label>
        <Input
          id={`${base}-source`}
          maxLength={PUBLIC_SOURCE_MAX}
          value={form.publicSourceRef}
          onChange={(e) => set("publicSourceRef", e.target.value)}
        />
      </div>
    </li>
  );
}

function ReconcileForm({
  testBillId,
  pagePath,
  differences,
  labellers,
  client,
}: {
  readonly testBillId: string;
  readonly pagePath: string;
  readonly differences: readonly Difference[];
  readonly labellers: readonly { labeller: string; submittedAt: string }[];
  readonly client: ApiClient;
}) {
  const reasonId = useId();
  const [forms, setForms] = useState<Readonly<Record<string, SettlementForm>>>({});
  const [reason, setReason] = useState("");
  const [ended, setEnded] = useState(false);
  if (ended) return <SessionEnded pagePath={pagePath} />;
  const unsettled = differences.filter(
    (d) => settlementProblem(forms[d.differenceKey] ?? EMPTY) !== undefined,
  ).length;
  const reasonMissing = reason.trim() === "" || reason.length > SETTLEMENT_REASON_MAX;
  const disabledReason =
    unsettled > 0
      ? tf("internal.reconcile.unsettled", { count: unsettled })
      : reasonMissing
        ? t("internal.reconcile.need-overall")
        : undefined;
  return (
    <ActionPanel
      testId="reconcile"
      label={t("internal.reconcile.save")}
      disabled={disabledReason !== undefined}
      {...(disabledReason ? { disabledReason } : {})}
      run={() =>
        client.call("POST /test-bills/{testBillId}/reconciliation", {
          params: { testBillId },
          body: reconcileBody(differences, forms, reason),
        })
      }
      doneText={t("internal.reconcile.done")}
      onStepUp={() => undefined}
      onSessionEnded={() => setEnded(true)}
    >
      {labellers.length > 0 ? (
        <ul className="text-sm" data-testid="reconcile-labellers">
          {labellers.map((l, i) => (
            <li key={l.labeller}>
              {tf("internal.reconcile.label-by", { n: i + 1, who: l.labeller })}{" "}
              <DateTime value={l.submittedAt} />
            </li>
          ))}
        </ul>
      ) : null}
      <ol className="flex flex-col gap-3">
        {differences.map((d) => (
          <DifferenceRow
            key={d.differenceKey}
            difference={d}
            form={forms[d.differenceKey] ?? EMPTY}
            onChange={(next) => setForms((f) => ({ ...f, [d.differenceKey]: next }))}
          />
        ))}
      </ol>
      <div className="flex flex-col gap-1">
        <label htmlFor={reasonId} className="font-medium">
          {t("internal.reconcile.overall")}
        </label>
        <Textarea
          id={reasonId}
          maxLength={SETTLEMENT_REASON_MAX}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
    </ActionPanel>
  );
}

export function ReconcilePage({
  testBillId,
  pagePath,
  client = tabClient(),
}: {
  readonly testBillId: string;
  readonly pagePath: string;
  readonly client?: ApiClient;
}) {
  const differences = useApiData<unknown>(
    "GET /test-bills/{testBillId}/differences",
    { params: { testBillId } },
    client,
  );
  const labels = useApiData<unknown>(
    "GET /test-bills/{testBillId}/labels",
    { params: { testBillId } },
    client,
  );
  const labellers = labels.status === "ready" ? labellersOf(labels.data) : [];
  return (
    <section className="flex flex-col gap-4" data-testid="reconcile-page">
      <h1 className="text-2xl font-semibold">
        {tf("internal.reconcile.heading", { id: testBillId })}
      </h1>
      <LoadState data={differences} pagePath={pagePath}>
        {(answer) => {
          const list = differencesOf(answer);
          return (
            <>
              {list.length === 0 ? (
                <p data-testid="reconcile-none">{t("internal.reconcile.none")}</p>
              ) : null}
              <ReconcileForm
                testBillId={testBillId}
                pagePath={pagePath}
                differences={list}
                labellers={labellers}
                client={client}
              />
            </>
          );
        }}
      </LoadState>
    </section>
  );
}
