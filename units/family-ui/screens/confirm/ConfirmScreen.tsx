"use client";
// M5 Confirm a few details (W14; US3.5 part; BR6.1, BR6.2, BR6.9; AC3.4.3; S15a, S30, S32, S33).
// On mount `GET /case`, `GET /lines` and `GET /checklist`; a 409 shows "We're still reading your
// bill" and reads again. "Confirm and see my report" sends a changed stage first, then `PUT /case`
// with `caseBody()`, then marks the case submitted and goes to `/report`. Every failed save keeps
// the family's values.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { CaseView, Checklist, LinesView, LineView } from "@/contracts/types/shapes";
import { t, tf, type TextKey } from "@/text/catalogue";
import { api } from "@/units/family-ui/api/api";
import { errorTextKey, isFamilyError } from "@/units/family-ui/api/errors";
import { BILL_STAGES, isCaseView, isChecklist, isLinesView } from "@/units/family-ui/api/guards";
import { familyGo } from "@/units/family-ui/journey/familyGo";
import { useJourney } from "@/units/family-ui/journey/JourneyProvider";
import { POLL_INTERVAL_MS } from "@/units/family-ui/journey/useProgressPoll";
import { useScreenMarks } from "@/units/family-ui/journey/useScreenMarks";
import { AlertBox } from "@/units/family-ui/parts/AlertBox";
import { ChoiceGroup } from "@/units/family-ui/parts/ChoiceGroup";
import { ConfirmDialog } from "@/units/family-ui/parts/ConfirmDialog";
import { StatusRegion } from "@/units/family-ui/parts/StatusRegion";
import { PagePrompts, type PromptActions } from "@/units/family-ui/screens/upload/UploadParts";
import {
  CASE_FORM_FIELDS,
  PAYMENT_MODES,
  TREATMENTS,
  caseBody,
  formOf,
  formProblems,
  foundStage,
  notSure,
  type CaseForm,
  type CaseFormField,
} from "./caseForm";
import { HeldLine, TextRow, UnreadLines } from "./ConfirmParts";
import { lineAnswers, typedAnswer, type HeldField } from "./lineAnswers";

function codeOf(error: unknown): string {
  return isFamilyError(error) ? error.code : "INTERNAL";
}

/** The label of a bill stage. */
function stageLabel(stage: string): string {
  const known = BILL_STAGES.find((s) => s === stage);
  return known ? t(`family.upload.stage.${known}`) : stage;
}

/** The label of each text field of the stay. */
const TEXT_FIELDS: Partial<Record<CaseFormField, TextKey>> = {
  hospitalName: "family.confirm.hospital",
  hospitalCity: "family.confirm.city",
  admissionDate: "family.confirm.admitted",
  dischargeDate: "family.confirm.discharged",
  insurerOrTpa: "family.confirm.insurer",
};

/** What the screen has read. */
interface Loaded {
  readonly caseView: CaseView;
  readonly linesView: LinesView;
  readonly checklist?: Checklist;
}

type LoadState = "loading" | "still-reading" | "failed" | "ready";

/** The page prompts shown on M5: unreadable and failed pages only (W14 step 6). */
function pagePromptsOf(checklist?: Checklist) {
  return (checklist?.pagePrompts ?? []).filter(
    (p) => p.prompt === "unreadable" || p.prompt === "read-failed",
  );
}

/** M5. */
export function ConfirmScreen() {
  const router = useRouter();
  const { state, dispatch, engine } = useJourney();
  const [load, setLoad] = useState<LoadState>("loading");
  const [loaded, setLoaded] = useState<Loaded | undefined>();
  const [form, setForm] = useState<CaseForm | undefined>();
  const [problems, setProblems] = useState<Partial<Record<CaseFormField, TextKey>>>({});
  const [stage, setStage] = useState<string | undefined>();
  const [stageChoice, setStageChoice] = useState<string | undefined>();
  const [changingStage, setChangingStage] = useState(false);
  const [busyLine, setBusyLine] = useState<string | undefined>();
  const [lineProblems, setLineProblems] = useState<
    Record<string, Partial<Record<HeldField, TextKey>>>
  >({});
  const [lineErrors, setLineErrors] = useState<Record<string, string>>({});
  const [confirmedLines, setConfirmedLines] = useState<ReadonlySet<string>>(() => new Set());
  const [dialog, setDialog] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | undefined>();
  const [announcement, setAnnouncement] = useState("");
  const [attempt, setAttempt] = useState(0);
  const lookingNow = useRef(false);
  useScreenMarks(load === "ready");

  const gateClosed = useCallback(() => {
    if (!state.noticeSeen) return familyGo(router, "/", { replace: true });
    familyGo(router, "/consent", { replace: true });
  }, [state.noticeSeen, router]);

  const readLines = useCallback(async () => {
    const { value } = await api("GET", "/api/lines", { guard: isLinesView });
    dispatch({ type: "lines-view", linesView: value });
    return value;
  }, [dispatch]);

  const readChecklist = useCallback(async () => {
    try {
      const { value } = await api("GET", "/api/checklist", { guard: isChecklist });
      return value;
    } catch {
      // The page prompts are an extra: the rest of the screen works without them.
      return undefined;
    }
  }, []);

  // The reads on mount, on "Try again" and while the bill is still being read (S30).
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const [caseRead, linesView, checklist] = await Promise.all([
          api("GET", "/api/case", { guard: isCaseView }),
          readLines(),
          readChecklist(),
        ]);
        if (!live) return;
        const caseView = caseRead.value;
        dispatch({ type: "case-view", caseView });
        setLoaded({ caseView, linesView, ...(checklist ? { checklist } : {}) });
        setForm((now) => now ?? formOf(caseView));
        setStage((now) => now ?? caseView.billStage);
        setLoad("ready");
      } catch (error) {
        if (!live) return;
        const code = codeOf(error);
        if (code === "GATE_NOT_PASSED") return gateClosed();
        if (code === "JOB_RUNNING") {
          setLoad("still-reading");
          timer = setTimeout(() => void read(), POLL_INTERVAL_MS);
          return;
        }
        setLoad("failed");
      }
    };
    void Promise.resolve().then(read);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [attempt, dispatch, gateClosed, readLines, readChecklist]);

  /** Sends one `PATCH` per held field of a line, in order, then reads the lines again (BR6.9). */
  async function answerLine(line: LineView, typed: Partial<Record<HeldField, string>>) {
    setLineErrors((now) => ({ ...now, [line.lineId]: "" }));
    const result = lineAnswers(line, typed);
    if ("problems" in result) {
      setLineProblems((now) => ({ ...now, [line.lineId]: result.problems }));
      const first = Object.keys(result.problems)[0];
      document.getElementById(`confirm-${line.lineId}-${first}`)?.focus();
      return;
    }
    setLineProblems((now) => ({ ...now, [line.lineId]: {} }));
    setBusyLine(line.lineId);
    try {
      for (const answer of result.answers) {
        try {
          await api("PATCH", `/api/lines/${encodeURIComponent(line.lineId)}`, { body: answer });
        } catch (error) {
          if (codeOf(error) === "VALIDATION_FAILED") {
            const field = answer.field;
            const shown = typedAnswer(field, "");
            const problem = "problem" in shown ? shown.problem : "error.validation-failed";
            setLineProblems((now) => ({ ...now, [line.lineId]: { [field]: problem } }));
            return;
          }
          throw error;
        }
      }
      setConfirmedLines((now) => new Set(now).add(line.lineId));
      setAnnouncement(t("family.confirm.confirmed"));
      const linesView = await readLines();
      setLoaded((now) => (now ? { ...now, linesView } : now));
    } catch (error) {
      const code = codeOf(error);
      if (code === "GATE_NOT_PASSED") return gateClosed();
      setLineErrors((now) => ({ ...now, [line.lineId]: t("family.lines.save-failed") }));
    } finally {
      setBusyLine(undefined);
    }
  }

  function setField(field: CaseFormField, value: string) {
    setForm((now) => (now ? { ...now, [field]: value } : now));
    setProblems((now) => ({ ...now, [field]: undefined }));
  }

  const promptActions: PromptActions = {
    keep: () => undefined,
    removeFile: () => undefined,
    skipPage: (pageId) =>
      void (async () => {
        try {
          await api("POST", `/api/pages/${encodeURIComponent(pageId)}/skip`);
        } catch (error) {
          return setMessage(t(errorTextKey(codeOf(error))));
        }
        const checklist = await readChecklist();
        setLoaded((now) => (now ? { ...now, ...(checklist ? { checklist } : {}) } : now));
      })(),
    retake: (pageId, file) => void engine.add([file], { replacesPageId: pageId }),
    addPage: () => undefined,
  };

  /** The held lines, or none when there are none to confirm. */
  const heldLines = (loaded?.linesView.lines ?? []).filter(
    (line) => loaded?.linesView.toConfirm.includes(line.lineId) || confirmedLines.has(line.lineId),
  );
  const leftCount = (loaded?.linesView.toConfirm ?? []).filter(
    (id) => !confirmedLines.has(id),
  ).length;

  /** "Look now": the question closes and focus moves to the first held line (W14 step 8). */
  function lookNow() {
    lookingNow.current = true;
    setDialog(false);
  }

  function firstHeldControl(): HTMLElement | null {
    if (!lookingNow.current) return null;
    lookingNow.current = false;
    return document.querySelector(
      '[data-testid="confirm-line"] input, [data-testid="confirm-line"] button',
    ) as HTMLElement | null;
  }

  async function submit(continueAnyway: boolean) {
    if (busy || !form || !loaded) return;
    setMessage(undefined);
    const found = formProblems(form);
    setProblems(found);
    const firstProblem = CASE_FORM_FIELDS.find((f) => found[f]);
    if (firstProblem) {
      document.getElementById(`confirm-${firstProblem}`)?.focus();
      return setAnnouncement(t(found[firstProblem]!));
    }
    if (leftCount > 0 && !continueAnyway) return setDialog(true);
    setDialog(false);
    setBusy(true);
    try {
      const answered = loaded.caseView.billStage;
      const changed = stage !== undefined && stage !== answered;
      if (changed) await api("PUT", "/api/case/bill-stage", { body: { billStage: stage } });
      const confirmedStage =
        loaded.caseView.billStageMismatch && !changed && stageChoice === answered
          ? answered
          : undefined;
      await api("PUT", "/api/case", { body: caseBody(form, confirmedStage) });
      dispatch({ type: "case-submitted" });
      familyGo(router, "/report");
    } catch (error) {
      const code = codeOf(error);
      if (code === "GATE_NOT_PASSED") return gateClosed();
      if (code === "JOB_RUNNING") setMessage(t("family.confirm.still-reading"));
      else if (code === "VALIDATION_FAILED") setMessage(t("error.validation-failed"));
      else setMessage(t(errorTextKey(code)));
    } finally {
      setBusy(false);
    }
  }

  const caseView = loaded?.caseView;
  return (
    <section aria-labelledby="confirm-heading">
      <h1 id="confirm-heading" className="text-2xl font-semibold" data-testid="confirm-heading">
        {t("family.confirm.heading")}
      </h1>
      <StatusRegion text={announcement} testId="confirm-announce" />
      {load === "still-reading" ? (
        <p className="mt-4" role="status" data-testid="confirm-still-reading">
          {t("family.confirm.still-reading")}
        </p>
      ) : null}
      {load === "loading" ? (
        <p className="mt-4" data-testid="confirm-loading">
          {t("family.common.loading")}
        </p>
      ) : null}
      {load === "failed" ? (
        <AlertBox
          tone="error"
          text={t("family.common.load-failed")}
          testId="confirm-load-failed"
          action={{
            label: t("family.common.try-again"),
            testId: "confirm-try-again",
            onClick: () => {
              setLoad("loading");
              setAttempt((n) => n + 1);
            },
          }}
        />
      ) : null}
      {load === "ready" && caseView && form ? (
        <>
          <section aria-labelledby="confirm-stay-heading" className="mt-6">
            <h2 id="confirm-stay-heading" className="text-lg font-semibold">
              {t("family.confirm.stay-heading")}
            </h2>
            {CASE_FORM_FIELDS.filter((f) => TEXT_FIELDS[f]).map((field) => {
              const notes: { text: string; testId: string }[] = [];
              if (form[field] === "" && !caseView[field]) {
                notes.push({
                  text: t("family.common.please-fill-in"),
                  testId: `confirm-fill-in-${field}`,
                });
              }
              if (notSure(caseView, field)) {
                notes.push({
                  text: t("family.common.not-sure"),
                  testId: `confirm-not-sure-${field}`,
                });
              }
              const time =
                field === "admissionDate"
                  ? caseView.admissionTime
                  : field === "dischargeDate"
                    ? caseView.dischargeTime
                    : undefined;
              return (
                <div key={field}>
                  <TextRow
                    id={`confirm-${field}`}
                    label={t(TEXT_FIELDS[field]!)}
                    hint={
                      field === "admissionDate" || field === "dischargeDate"
                        ? t("family.confirm.date-hint")
                        : undefined
                    }
                    notes={notes}
                    value={form[field]}
                    onChange={(value) => setField(field, value)}
                    error={problems[field] ? t(problems[field]) : undefined}
                    testId={`confirm-field-${field}`}
                  />
                  {time ? (
                    <p className="mt-1 text-sm" data-testid={`confirm-time-${field}`}>
                      {`${time.value} ${t("family.common.ist")}`}
                    </p>
                  ) : null}
                </div>
              );
            })}
            <ChoiceGroup
              name="confirm-treatment"
              legend={t("family.confirm.treatment")}
              options={TREATMENTS.map((v) => ({
                value: v,
                label: t(`family.confirm.treatment.${v}`),
                testId: `confirm-treatment-${v}`,
              }))}
              value={form.treatmentType || undefined}
              onChange={(value) => setField("treatmentType", value)}
            />
            <ChoiceGroup
              name="confirm-paying"
              legend={t("family.confirm.paying")}
              options={PAYMENT_MODES.map((v) => ({
                value: v,
                label: t(`family.confirm.paying.${v}`),
                testId: `confirm-paying-${v}`,
              }))}
              value={form.paymentMode || undefined}
              onChange={(value) => setField("paymentMode", value)}
            />
            <div className="mt-4" data-testid="confirm-stage">
              <p className="font-semibold">{t("family.confirm.when")}</p>
              {stage ? <p data-testid="confirm-stage-value">{stageLabel(stage)}</p> : null}
              {changingStage ? (
                <ChoiceGroup
                  name="confirm-stage"
                  legend={t("family.confirm.when")}
                  options={BILL_STAGES.map((v) => ({
                    value: v,
                    label: t(`family.upload.stage.${v}`),
                    testId: `confirm-stage-${v}`,
                  }))}
                  value={stage}
                  onChange={setStage}
                />
              ) : (
                <Button
                  variant="secondary"
                  className="mt-2"
                  onClick={() => setChangingStage(true)}
                  data-testid="confirm-stage-change"
                >
                  {t("family.confirm.change")}
                </Button>
              )}
            </div>
            {caseView.billStageMismatch && caseView.billStage ? (
              <div className="mt-4" data-testid="confirm-mismatch">
                <ChoiceGroup
                  name="confirm-mismatch"
                  legend={tf("family.confirm.mismatch", {
                    answer: stageLabel(caseView.billStage),
                    found: stageLabel(foundStage(caseView.billStage)),
                  })}
                  options={[caseView.billStage, foundStage(caseView.billStage)].map((v) => ({
                    value: v,
                    label: stageLabel(v),
                    testId: `confirm-mismatch-${v}`,
                  }))}
                  value={stageChoice}
                  onChange={(value) => {
                    setStageChoice(value);
                    setStage(value);
                  }}
                />
              </div>
            ) : null}
          </section>
          {heldLines.length > 0 ? (
            <section
              aria-labelledby="confirm-unclear-heading"
              className="mt-6"
              data-testid="confirm-unclear"
            >
              <h2 id="confirm-unclear-heading" className="text-lg font-semibold">
                {leftCount === 1
                  ? t("family.confirm.unclear-heading-one")
                  : tf("family.confirm.unclear-heading", { count: leftCount })}
              </h2>
              <ul className="mt-2 space-y-2">
                {heldLines.map((line) => (
                  <HeldLine
                    key={line.lineId}
                    line={line}
                    busy={busyLine === line.lineId}
                    confirmed={confirmedLines.has(line.lineId)}
                    problems={lineProblems[line.lineId] ?? {}}
                    error={lineErrors[line.lineId] || undefined}
                    onAnswer={(l, typed) => void answerLine(l, typed)}
                  />
                ))}
              </ul>
            </section>
          ) : null}
          <UnreadLines lines={loaded?.linesView.unreadLines ?? []} />
          <PagePrompts
            prompts={pagePromptsOf(loaded?.checklist)}
            rows={state.uploads.files}
            actions={promptActions}
            hasReport={false}
          />
          <Button
            variant="secondary"
            className="mt-6"
            onClick={() => {
              dispatch({ type: "lines-return-to", to: "/confirm" });
              familyGo(router, "/report/lines");
            }}
            data-testid="confirm-see-all"
          >
            {t("family.confirm.see-all-lines")}
          </Button>
          {message ? <AlertBox tone="error" text={message} testId="confirm-message" /> : null}
          <div
            className="sticky bottom-0 -mx-4 mt-6 border-t border-border-input/30 bg-background px-4 py-3"
            data-testid="confirm-action-bar"
          >
            <Button
              className="w-full lg:w-auto"
              onClick={() => void submit(false)}
              aria-disabled={busy ? true : undefined}
              data-testid="confirm-submit"
            >
              {t("family.confirm.submit")}
            </Button>
          </div>
          <ConfirmDialog
            open={dialog}
            title={t("family.confirm.submit")}
            text={
              leftCount === 1
                ? t("family.confirm.left-one")
                : tf("family.confirm.left-many", { count: leftCount })
            }
            confirmLabel={t("family.confirm.continue-anyway")}
            cancelLabel={t("family.confirm.look-now")}
            onConfirm={() => void submit(true)}
            onCancel={lookNow}
            focusOnClose={firstHeldControl}
            testId="confirm-left-dialog"
          />
        </>
      ) : null}
    </section>
  );
}
