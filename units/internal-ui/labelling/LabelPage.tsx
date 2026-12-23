"use client";

import { useCallback, useReducer, useState } from "react";
import { Button } from "@/components/ui/button";
import { tabClient, type ApiClient, type CallFailure } from "@/units/internal-ui/api/ApiClient";
import { useApiData, type ApiData } from "@/units/internal-ui/api/useApiData";
import { DraftStatus } from "@/units/internal-ui/labelling/DraftStatus";
import { LabelForm } from "@/units/internal-ui/labelling/LabelForm";
import {
  emptyForm,
  formOf,
  labelReducer,
  toDraft,
  toEnvelope,
  type FormProblem,
  type LabelAction,
  type LabelFormState,
} from "@/units/internal-ui/labelling/labelState";
import { useLabelDraft } from "@/units/internal-ui/labelling/useLabelDraft";
import { ConfirmDialog } from "@/units/internal-ui/parts/ConfirmDialog";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { LoadState } from "@/units/internal-ui/parts/LoadState";
import { SessionEnded } from "@/units/internal-ui/parts/SessionEnded";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import { billPath, coverageLine, pagesOf, toCoverage } from "@/units/internal-ui/testset/bills";
import { PageViewer } from "@/units/internal-ui/uploads/PagePicture";
import { t, tf } from "@/text/catalogue";

/*
 * `/internal/test-set/bills/{testBillId}/label` (internal-ui W9; frontend-components LabelPage; S8,
 * S9, S15, S16; BR4.1 to BR4.4; NFR1.4, NFR1.5, NFR8.3; code-generation Step 35). The page reads
 * `GET …/labelling` (pages, coverage, the viewer's own label, whether the other person has
 * submitted, never the other label) and `GET …/label-draft`. The form starts from the draft, else
 * the viewer's submitted label, else empty, and sits beside the page picture (two columns from
 * 1024 px). "Submit labels" checks the required parts, then `POST …/labels`. LABELS_COMPLETE stops
 * saving, discards the draft and links to reconciliation. A bill with no pages cannot be labelled
 * (D4 item 2).
 */

/** What `GET …/labelling` answers, as the page reads it. */
export interface LabellingView {
  readonly pages: readonly number[];
  readonly coverageText?: string;
  readonly otherSubmitted: boolean;
  readonly own?: {
    readonly submittedAt: string;
    readonly frozen: boolean;
    readonly label: unknown;
  };
}

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** The labelling answer, field by field. */
export function labellingOf(answer: unknown): LabellingView {
  const a = record(answer);
  const own = record(a.ownLabel);
  const coverage = toCoverage(a.coverage);
  return {
    pages: pagesOf(a.pages),
    ...(coverage ? { coverageText: coverageLine(coverage) } : {}),
    otherSubmitted: a.otherSubmitted === true,
    ...(typeof own.submittedAt === "string"
      ? {
          own: {
            submittedAt: own.submittedAt,
            frozen: own.frozen === true,
            label: own.label,
          },
        }
      : {}),
  };
}

/** What `GET …/label-draft` answers. */
export interface DraftView {
  readonly revision: number;
  readonly savedAt?: string;
  readonly draft?: unknown;
}

/** The draft answer, field by field. */
export function draftOf(answer: unknown): DraftView {
  const a = record(answer);
  return {
    revision: typeof a.revision === "number" && a.revision >= 0 ? a.revision : 0,
    ...(typeof a.savedAt === "string" ? { savedAt: a.savedAt } : {}),
    ...(a.draft !== undefined ? { draft: a.draft } : {}),
  };
}

/** Where the form starts: the draft, else the viewer's own submitted label, else empty. */
export function startOf(
  labelling: LabellingView,
  draft: DraftView,
): { readonly form: LabelFormState; readonly from: "draft" | "own" | "empty" } {
  if (draft.draft !== undefined)
    return { form: formOf(draft.draft, labelling.pages), from: "draft" };
  if (labelling.own) return { form: formOf(labelling.own.label, labelling.pages), from: "own" };
  return { form: emptyForm(labelling.pages), from: "empty" };
}

function Frozen({ testBillId }: { readonly testBillId: string }) {
  return (
    <div role="status" data-testid="label-frozen" className="flex flex-col gap-2">
      <p>{t("internal.label.frozen")}</p>
      <p>
        <InternalLink href={billPath(testBillId, "reconcile")} prefetch={false}>
          {t("internal.bill.reconcile")}
        </InternalLink>
      </p>
    </div>
  );
}

type Submit =
  | { readonly kind: "idle" }
  | { readonly kind: "sending" }
  | { readonly kind: "problems"; readonly problems: readonly FormProblem[] }
  | { readonly kind: "refused"; readonly error: CallFailure }
  | { readonly kind: "done" };

function Workspace({
  testBillId,
  pagePath,
  labelling,
  draft,
  client,
  onReload,
  intervalMs,
}: {
  readonly testBillId: string;
  readonly pagePath: string;
  readonly labelling: LabellingView;
  readonly draft: DraftView;
  readonly client: ApiClient;
  readonly onReload: () => void;
  readonly intervalMs?: number;
}) {
  const [start] = useState(() => startOf(labelling, draft));
  const [form, rawDispatch] = useReducer(labelReducer, start.form);
  const [shown, setShown] = useState(0);
  const [submit, setSubmit] = useState<Submit>({ kind: "idle" });
  const [frozen, setFrozen] = useState(false);
  const [ended, setEnded] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [discardError, setDiscardError] = useState<CallFailure | undefined>(undefined);
  const pages = labelling.pages;
  const build = useCallback(() => toDraft(form, pages), [form, pages]);
  const draftState = useLabelDraft({
    client,
    testBillId,
    start: draft,
    build,
    ...(intervalMs !== undefined ? { intervalMs } : {}),
  });
  const { saver } = draftState;
  const dispatch = useCallback(
    (action: LabelAction) => {
      rawDispatch(action);
      saver.changed();
    },
    [saver],
  );

  if (ended || draftState.status.kind === "ended") return <SessionEnded pagePath={pagePath} />;
  if (
    frozen ||
    (draftState.status.kind === "stopped" && draftState.status.code === "LABELS_COMPLETE")
  ) {
    return <Frozen testBillId={testBillId} />;
  }
  if (draftState.status.kind === "stopped") {
    return <p data-testid="label-gone">{t("internal.draft.gone")}</p>;
  }

  const sending = submit.kind === "sending";
  const send = async () => {
    if (sending) return;
    const checked = toEnvelope(form, pages);
    if (!checked.ok) {
      setSubmit({ kind: "problems", problems: checked.problems });
      return;
    }
    setSubmit({ kind: "sending" });
    const answer = await client.call("POST /test-bills/{testBillId}/labels", {
      params: { testBillId },
      body: { labels: checked.envelope },
    });
    if (answer.ok) {
      saver.submitted();
      setSubmit({ kind: "done" });
      return;
    }
    if (answer.kind === "session-ended") {
      setEnded(true);
      return;
    }
    if (answer.code === "LABELS_COMPLETE") {
      saver.stop("LABELS_COMPLETE");
      await saver.discard();
      setFrozen(true);
      return;
    }
    setSubmit({ kind: "refused", error: answer });
  };

  return (
    <div className="flex flex-col gap-4">
      <p data-testid="label-start">
        {start.from === "draft"
          ? t("internal.label.from-draft")
          : start.from === "own"
            ? t("internal.label.from-own")
            : t("internal.label.from-empty")}
      </p>
      <p data-testid="label-other">
        {labelling.otherSubmitted ? t("internal.label.other-yes") : t("internal.label.other-no")}
      </p>
      <DraftStatus status={draftState.status} onRetry={draftState.saveNow} onReload={onReload} />
      <div className="grid gap-6 lg:grid-cols-2">
        <PageViewer
          source="test-bill"
          testBillId={testBillId}
          pages={pages}
          shown={shown}
          onShow={setShown}
        />
        <LabelForm
          testBillId={testBillId}
          pages={pages}
          state={form}
          dispatch={dispatch}
          shownPage={shown}
          onShowPage={setShown}
          disabled={draftState.status.kind === "stale"}
        />
      </div>
      {submit.kind === "problems" ? (
        <div
          role="alert"
          tabIndex={-1}
          data-testid="label-problems"
          className="rounded-lg border-2 border-destructive p-4"
        >
          <h2 className="font-semibold">{t("internal.error-summary")}</h2>
          <ul className="list-disc pl-5">
            {submit.problems.slice(0, 50).map((p, i) => (
              <li key={i}>{`${p.where}: ${t(p.text)}`}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {submit.kind === "refused" ? <ErrorSummary error={submit.error} /> : null}
      {submit.kind === "done" ? (
        <p role="status" data-testid="label-submitted">
          {tf("internal.label.submitted", {
            other: labelling.otherSubmitted ? t("internal.yes") : t("internal.no"),
          })}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          onClick={() => void send()}
          disabled={sending || pages.length === 0 || draftState.status.kind === "stale"}
        >
          {sending ? t("internal.sending") : t("internal.label.submit")}
        </Button>
        <Button variant="secondary" onClick={() => setDiscarding(true)} disabled={sending}>
          {t("internal.draft.discard")}
        </Button>
        {pages.length === 0 ? (
          <p className="text-sm" data-testid="label-no-pages">
            {t("internal.label.no-pages")}
          </p>
        ) : null}
      </div>
      <ErrorSummary error={discardError} />
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title={t("internal.draft.discard-title")}
        description={t("internal.draft.discard-body")}
        confirmLabel={t("internal.draft.discard")}
        destructive
        onConfirm={() => {
          setDiscarding(false);
          void draftState.discard().then((error) => {
            setDiscardError(error);
            if (!error) rawDispatch({ type: "replace", form: emptyForm(pages) });
          });
        }}
      />
    </div>
  );
}

function bothReady(a: ApiData<unknown>, b: ApiData<unknown>): ApiData<readonly [unknown, unknown]> {
  if (a.status === "error") return a;
  if (b.status === "error") return b;
  if (a.status === "loading" || b.status === "loading") return { status: "loading" };
  return { status: "ready", data: [a.data, b.data] };
}

export function LabelPage({
  testBillId,
  pagePath,
  client = tabClient(),
  intervalMs,
  reloadPage = () => window.location.reload(),
}: {
  readonly testBillId: string;
  readonly pagePath: string;
  readonly client?: ApiClient;
  readonly intervalMs?: number;
  /** "Reload" after DRAFT_STALE: a fresh page load reads the latest draft and its revision. */
  readonly reloadPage?: () => void;
}) {
  const labelling = useApiData<unknown>(
    "GET /test-bills/{testBillId}/labelling",
    { params: { testBillId } },
    client,
  );
  const draft = useApiData<unknown>(
    "GET /test-bills/{testBillId}/label-draft",
    { params: { testBillId } },
    client,
  );
  const reload = () => {
    labelling.reload();
    draft.reload();
  };
  const both = { ...bothReady(labelling, draft), reload };
  return (
    <section className="flex flex-col gap-4" data-testid="label-page">
      <h1 className="text-2xl font-semibold">{tf("internal.label.heading", { id: testBillId })}</h1>
      {both.status === "error" && both.error.code === "LABELS_COMPLETE" ? (
        <Frozen testBillId={testBillId} />
      ) : (
        <LoadState data={both} pagePath={pagePath}>
          {([l, d]) => {
            const view = labellingOf(l);
            if (view.own?.frozen) return <Frozen testBillId={testBillId} />;
            return (
              <>
                {view.coverageText ? <p>{view.coverageText}</p> : null}
                <Workspace
                  testBillId={testBillId}
                  pagePath={pagePath}
                  labelling={view}
                  draft={draftOf(d)}
                  client={client}
                  onReload={reloadPage}
                  {...(intervalMs !== undefined ? { intervalMs } : {})}
                />
              </>
            );
          }}
        </LoadState>
      )}
    </section>
  );
}
