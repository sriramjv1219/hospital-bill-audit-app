"use client";

import { useId, useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import {
  tabClient,
  RATE_LIMIT_PAUSE_MS,
  type ApiClient,
  type CallFailure,
} from "@/units/internal-ui/api/ApiClient";
import { CallPacer } from "@/units/internal-ui/api/callPacer";
import { ActionPanel } from "@/units/internal-ui/parts/ActionPanel";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import {
  checkAdd,
  emptyAddForm,
  MAX_SET_FILE_BYTES,
  readSyntheticSet,
  type AddForm,
  type Problems,
} from "@/units/internal-ui/testset/addBill";
import { billPath, TEST_SET } from "@/units/internal-ui/testset/bills";
import { CoverageFields, FieldProblem } from "@/units/internal-ui/testset/CoverageFields";
import { RESIDENCY_PAGE } from "@/units/internal-ui/uploads/ChunkedUploader";
import { t, tf, type TextKey } from "@/text/catalogue";

/*
 * `/internal/test-set/bills/new` (internal-ui W11 steps 1 and 2; frontend-components
 * AddTestBillPage; code-generation Step 32), ops only. One bill: the source (consented or
 * synthetic; beta bills arrive only through the hand-over), the consent of a consented bill, and
 * the coverage labels, with the capture quality checked against the format before sending. None of
 * the consent fields is kept for a step-up (BR2.3); this action needs none. A synthetic set is
 * registered from its file, one `POST test-bills` per bill, paced under the call limit.
 * REAL_BILLS_NOT_ALLOWED shows its catalogue text with the residency page.
 */

function Field({
  id,
  label,
  hint,
  problem,
  children,
}: {
  readonly id: string;
  readonly label: TextKey;
  readonly hint?: TextKey;
  readonly problem?: TextKey;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-medium">
        {t(label)}
      </label>
      {hint ? <p className="text-sm text-muted-foreground">{t(hint)}</p> : null}
      {children}
      <FieldProblem id={`${id}-problem`} problem={problem} />
    </div>
  );
}

function ResidencyNote({ error }: { readonly error: CallFailure | undefined }) {
  if (error?.code !== "REAL_BILLS_NOT_ALLOWED") return null;
  return (
    <p data-testid="add-residency">
      <InternalLink href={RESIDENCY_PAGE} prefetch={false}>
        {t("internal.upload.residency-link")}
      </InternalLink>
    </p>
  );
}

function OneBill({
  staffId,
  client,
  onEnded,
}: {
  readonly staffId: string;
  readonly client: ApiClient;
  readonly onEnded: () => void;
}) {
  const base = useId();
  const [form, setForm] = useState<AddForm>(() => emptyAddForm(staffId));
  const [problems, setProblems] = useState<Problems>({});
  const [refusal, setRefusal] = useState<CallFailure | undefined>(undefined);
  const [added, setAdded] = useState<string | undefined>(undefined);
  const set = <K extends keyof AddForm>(key: K, value: AddForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));
  const text = (key: keyof AddForm & string, label: TextKey, hint?: TextKey, max = 80) => (
    <Field id={`${base}-${key}`} label={label} problem={problems[key]} {...(hint ? { hint } : {})}>
      <Input
        id={`${base}-${key}`}
        value={form[key] as string}
        maxLength={max}
        aria-invalid={problems[key] ? true : undefined}
        aria-describedby={problems[key] ? `${base}-${key}-problem` : undefined}
        className="max-w-xl"
        onChange={(e) => set(key, e.target.value as never)}
      />
    </Field>
  );
  return (
    <ActionPanel
      testId="add-bill"
      label={t("internal.add.send")}
      beforeSend={() => {
        const checked = checkAdd(form);
        setProblems(checked.problems);
        return checked.body !== undefined;
      }}
      run={() => {
        setRefusal(undefined);
        return client.call("POST /test-bills", { body: checkAdd(form).body });
      }}
      doneText={(answer) =>
        tf("internal.add.done", {
          id: String((answer.data as { testBillId?: unknown })?.testBillId ?? ""),
        })
      }
      onDone={(answer) => {
        const id = (answer.data as { testBillId?: unknown })?.testBillId;
        setAdded(typeof id === "string" ? id : undefined);
        setForm(emptyAddForm(staffId));
      }}
      onRefused={setRefusal}
      onStepUp={() => undefined}
      onSessionEnded={onEnded}
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="text-lg font-semibold">{t("internal.add.source")}</legend>
        {(["consented", "synthetic"] as const).map((s) => (
          <label key={s} className="flex min-h-11 items-center gap-2">
            <input
              type="radio"
              name={`${base}-source`}
              value={s}
              checked={form.source === s}
              onChange={() => set("source", s)}
              className="size-5"
            />
            {s === "consented" ? t("internal.source.consented") : t("internal.source.synthetic")}
          </label>
        ))}
        <p className="text-sm text-muted-foreground">{t("internal.add.beta-note")}</p>
        <FieldProblem id={`${base}-source-problem`} problem={problems.source} />
      </fieldset>
      {form.source === "consented" ? (
        <fieldset className="flex flex-col gap-3" data-testid="add-consent">
          <legend className="text-lg font-semibold">{t("internal.add.consent")}</legend>
          {(["new", "existing"] as const).map((c) => (
            <label key={c} className="flex min-h-11 items-center gap-2">
              <input
                type="radio"
                name={`${base}-consent`}
                value={c}
                checked={form.consent === c}
                onChange={() => set("consent", c)}
                className="size-5"
              />
              {c === "new" ? t("internal.add.consent-new") : t("internal.add.consent-existing")}
            </label>
          ))}
          {form.consent === "existing" ? (
            text("existing", "internal.add.existing")
          ) : (
            <>
              <p>{t("internal.add.consent-kind")}</p>
              <Field
                id={`${base}-givenOn`}
                label="internal.add.given-on"
                problem={problems.givenOn}
              >
                <Input
                  id={`${base}-givenOn`}
                  type="date"
                  value={form.givenOn}
                  aria-invalid={problems.givenOn ? true : undefined}
                  className="max-w-xs"
                  onChange={(e) => set("givenOn", e.target.value)}
                />
              </Field>
              {text("referenceCode", "internal.add.reference", "internal.add.reference-hint", 16)}
              {text("collectedBy", "internal.add.collected-by", "internal.add.collected-hint", 26)}
            </>
          )}
        </fieldset>
      ) : null}
      {form.source === "synthetic" ? (
        <fieldset className="flex flex-col gap-3" data-testid="add-synthetic">
          <legend className="text-lg font-semibold">{t("internal.add.synthetic")}</legend>
          {text("testBillId", "internal.add.bill-id-label", undefined, 26)}
          {text("fingerprint", "internal.add.fingerprint-label", undefined, 64)}
          {text("generatorVersion", "internal.add.version-label", undefined, 64)}
        </fieldset>
      ) : null}
      <CoverageFields
        value={form.coverage}
        onChange={(coverage) => set("coverage", coverage)}
        problems={problems}
      />
      <ResidencyNote error={refusal} />
      {added ? (
        <p>
          <InternalLink href={billPath(added)} prefetch={false}>
            {t("internal.add.open")}
          </InternalLink>
        </p>
      ) : null}
    </ActionPanel>
  );
}

type SetState =
  | { readonly kind: "idle" }
  | { readonly kind: "problem"; readonly problem: TextKey }
  | { readonly kind: "sending"; readonly done: number; readonly of: number }
  | {
      readonly kind: "stopped";
      readonly done: number;
      readonly of: number;
      readonly at: string;
      readonly error: CallFailure;
    }
  | { readonly kind: "done"; readonly of: number };

/** Registers every bill of a synthetic set file, one call each, paced and in order. */
export function SyntheticSetImport({
  client,
  onEnded,
  pacer,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: {
  readonly client: ApiClient;
  readonly onEnded: () => void;
  readonly pacer?: CallPacer;
  readonly sleep?: (ms: number) => Promise<void>;
}) {
  const base = useId();
  const [state, setState] = useState<SetState>({ kind: "idle" });
  const [paced] = useState(() => pacer ?? new CallPacer(undefined, sleep));
  const sending = state.kind === "sending";

  const pick = async (file: File | undefined) => {
    if (!file || sending) return;
    if (file.size > MAX_SET_FILE_BYTES) {
      setState({ kind: "problem", problem: "internal.set.too-large" });
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      setState({ kind: "problem", problem: "internal.set.unreadable" });
      return;
    }
    const read = readSyntheticSet(text);
    if (!read.ok) {
      setState({ kind: "problem", problem: read.problem });
      return;
    }
    const of = read.bills.length;
    for (const [i, bill] of read.bills.entries()) {
      setState({ kind: "sending", done: i, of });
      await paced.ready();
      let answer = await client.call("POST /test-bills", { body: bill.body });
      if (!answer.ok && answer.kind === "rate-limited") {
        await sleep(RATE_LIMIT_PAUSE_MS);
        await paced.ready();
        answer = await client.call("POST /test-bills", { body: bill.body });
      }
      if (!answer.ok) {
        if (answer.kind === "session-ended") {
          onEnded();
          return;
        }
        setState({ kind: "stopped", done: i, of, at: bill.testBillId, error: answer });
        return;
      }
    }
    setState({ kind: "done", of });
  };

  return (
    <section className="flex flex-col gap-3" data-testid="synthetic-set" aria-busy={sending}>
      <h2 className="text-lg font-semibold">{t("internal.set.heading")}</h2>
      <p className="text-sm text-muted-foreground">{t("internal.set.hint")}</p>
      <label htmlFor={`${base}-file`} className="font-medium">
        {t("internal.set.file")}
      </label>
      <input
        id={`${base}-file`}
        type="file"
        accept=".json,application/json"
        className="min-h-11"
        data-testid="synthetic-set-file"
        disabled={sending}
        onChange={(e) => void pick(e.target.files?.[0])}
      />
      {state.kind === "problem" ? (
        <p role="alert" data-testid="synthetic-set-problem">
          {t(state.problem)}
        </p>
      ) : null}
      {state.kind === "sending" ? (
        <p role="status" data-testid="synthetic-set-progress">
          {tf("internal.set.progress", { done: state.done, of: state.of })}
        </p>
      ) : null}
      {state.kind === "stopped" ? (
        <div data-testid="synthetic-set-stopped" className="flex flex-col gap-2">
          <p role="status">
            {tf("internal.set.stopped", { done: state.done, of: state.of, id: state.at })}
          </p>
          <ErrorSummary error={state.error} />
        </div>
      ) : null}
      {state.kind === "done" ? (
        <p role="status" data-testid="synthetic-set-done">
          {tf("internal.set.done", { of: state.of })}
        </p>
      ) : null}
    </section>
  );
}

export function AddTestBillPage({
  staffId,
  client = tabClient(),
}: {
  readonly staffId: string;
  readonly client?: ApiClient;
}) {
  const [ended, setEnded] = useState(false);
  if (ended) return <SessionEnded pagePath={TEST_SET.newBill} />;
  return (
    <section className="flex flex-col gap-6" data-testid="add-bill-page">
      <h1 className="text-2xl font-semibold">{t("internal.add.heading")}</h1>
      <OneBill staffId={staffId} client={client} onEnded={() => setEnded(true)} />
      <SyntheticSetImport client={client} onEnded={() => setEnded(true)} />
      <p>
        <InternalLink href={TEST_SET.bills} prefetch={false}>
          {t("internal.add.back")}
        </InternalLink>
      </p>
    </section>
  );
}
