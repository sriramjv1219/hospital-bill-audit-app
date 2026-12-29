"use client";
// M6 Your report (W16, W17; US3.3, US5.10 part, US6.7; BR6.10, BR7.1, BR7.2, BR7.9, BR7.11; FD
// R-02). It draws only a full report from the store, read through `loadReport()` on mount: a
// first-look answer shows "A few details need confirming…" and nothing else (BR6.10); a running job
// shows "Still checking" or, with a report shown, "Updating your report…" with the findings marked
// "Updating" (W17); the long waits of M4 sit at the top. The change notice is announced, takes
// focus and stays until dismissed. Findings open the M7 panel: a full view with a history entry on
// a phone, the right-hand panel from 1024 px (BR7.10). "Show full screen" draws the desk summary
// from memory with `pushState` and no request (W19, BR7.8). Report text is drawn as React text.
//
// Until code generation Step 42 builds M10 and the Discard dialog, "I'm done" and "Discard
// everything" end the session here and show the ending in place, as the walking skeleton did, so
// the other units' end-to-end specs keep their meaning (plan Q1 A, Q4 A).
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ReportContent } from "@/contracts/types/shapes";
import { t } from "@/text/catalogue";
import { api } from "@/units/family-ui/api/api";
import { isFamilyError } from "@/units/family-ui/api/errors";
import { isEndedResponse } from "@/units/family-ui/api/guards";
import { familyGo } from "@/units/family-ui/journey/familyGo";
import { useJourney } from "@/units/family-ui/journey/JourneyProvider";
import {
  loadReport,
  retryAfterGeneral,
  type ReportLoad,
} from "@/units/family-ui/journey/loadReport";
import { isActive } from "@/units/family-ui/journey/useProgressPoll";
import { useScreenMarks } from "@/units/family-ui/journey/useScreenMarks";
import { AlertBox } from "@/units/family-ui/parts/AlertBox";
import { ConfirmDialog } from "@/units/family-ui/parts/ConfirmDialog";
import { ShowMore } from "@/units/family-ui/parts/ShowMore";
import { StatusRegion } from "@/units/family-ui/parts/StatusRegion";
import { isWideNow, useWide } from "@/units/family-ui/parts/useWide";
import { SaveBar } from "@/units/family-ui/pdf/SaveBar";
import { findingsOf, type ReportFinding } from "@/units/family-ui/report/changeNotice";
import { DeskSummaryFull } from "@/units/family-ui/screens/desk/DeskSummaryFull";
import { FindingPanel } from "@/units/family-ui/screens/finding/FindingPanel";
import {
  Appendix,
  BillBreakdown,
  ChecksPart,
  DESK_FULL_SCREEN_ID,
  DeskSummarySection,
  Disclaimers,
  FindingCard,
  FindingFilter,
  JumpTo,
  LettersLink,
  Limitations,
  matchesFilter,
  Part,
  PlanQuestion,
  Summary,
  type FindingFilterValue,
} from "./ReportParts";

/** The address the full-screen desk summary shows while it is open (W19 step 2). */
export const DESK_ADDRESS = "/report/desk-summary";

function codeOf(error: unknown): string {
  return isFamilyError(error) ? error.code : "INTERNAL";
}

/** True when a part of a full report is still checking. */
export function anyStillChecking(report: ReportContent): boolean {
  return [
    report.summary,
    report.billBreakdown,
    report.findingsByCategory,
    report.lineAppendix,
    report.checks,
    report.nextSteps,
    report.billingDeskSummary,
  ].some((part) => part.state === "still-checking");
}

/** The screen's own view of where the report stands, from the last load. */
type View =
  | { readonly kind: "loading" }
  | { readonly kind: "shown" }
  | { readonly kind: "waiting" }
  | { readonly kind: "long-wait"; readonly jobState: "failed" | "timed-out" }
  | { readonly kind: "details-needed" }
  | { readonly kind: "general"; readonly retry: boolean }
  | { readonly kind: "error" };

/** The in-place ending until Step 42 (the skeleton's ending view and its test IDs). */
interface Ended {
  readonly deleted: boolean;
}

/** M6. */
export function ReportScreen() {
  const router = useRouter();
  const journey = useJourney();
  const { state, dispatch, loaders, readProgress } = journey;
  const report = state.report;
  const [view, setView] = useState<View>({ kind: "loading" });
  const [filter, setFilter] = useState<FindingFilterValue>("all");
  const [phonePanel, setPhonePanel] = useState(false);
  const [deskOpen, setDeskOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [discarding, setDiscarding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ended, setEnded] = useState<Ended | undefined>();
  const [endFailed, setEndFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const wide = useWide();
  const noticeRef = useRef<HTMLDivElement>(null);
  const panelHeading = useRef<HTMLHeadingElement>(null);
  const cards = useRef(new Map<string, HTMLElement>());
  const waitedForReport = useRef(false);
  const shownNotice = useRef<string | undefined>(undefined);
  useScreenMarks(report !== undefined || view.kind === "details-needed");

  const apply = useCallback(
    (load: ReportLoad) => {
      switch (load.kind) {
        case "report":
          return setView({ kind: "shown" });
        case "waiting":
          waitedForReport.current = true;
          return setView({ kind: "waiting" });
        case "long-wait":
          return setView({ kind: "long-wait", jobState: load.jobState });
        case "details-needed":
          return setView({ kind: "details-needed" });
        case "general":
          return setView({ kind: "general", retry: load.retry });
        case "route":
          return familyGo(router, load.to, { replace: true });
        case "error":
          return setView({ kind: "error" });
      }
    },
    [router],
  );

  // The read on mount, on "Try again", and each time the screen is shown again (W16 step 1).
  useEffect(() => {
    let live = true;
    void loadReport(loaders).then((load) => live && apply(load));
    return () => {
      live = false;
    };
  }, [loaders, apply, attempt]);

  // While a job runs with a report shown, the report stays and says it is updating (W17 step 2).
  // When the job has ended, the report is read again (W17 step 3; W16 step 3). The effect runs
  // when the job's state changes; the rest of what it needs is read from `latest` at that time.
  const job = state.job;
  const jobActive = isActive(job);
  const latest = useRef({ report, waiting: state.waiting, view, ended });
  useEffect(() => {
    latest.current = { report, waiting: state.waiting, view, ended };
  });
  useEffect(() => {
    const now = latest.current;
    if (!job || now.ended) return;
    if (jobActive) {
      if (now.report && now.waiting === "none") dispatch({ type: "waiting", value: "updating" });
      return;
    }
    if (now.waiting === "none" && now.view.kind !== "waiting") return;
    let live = true;
    void loadReport(loaders).then((load) => {
      if (!live) return;
      // The same revision read again after the job ended: the update is over.
      if (load.kind === "report") dispatch({ type: "waiting", value: "none" });
      apply(load);
    });
    return () => {
      live = false;
    };
  }, [job, jobActive, dispatch, loaders, apply]);

  // "Full report ready" once a wait ends in a full report (AC5.2.6).
  useEffect(() => {
    if (report && view.kind === "shown" && waitedForReport.current) {
      waitedForReport.current = false;
      setAnnouncement(t("family.report.full-ready"));
    }
  }, [report, view.kind]);

  // The change notice takes focus when it appears (W17 step 4).
  useEffect(() => {
    if (state.notice && state.notice !== shownNotice.current) {
      shownNotice.current = state.notice;
      noticeRef.current?.focus();
    }
  }, [state.notice]);

  // Back from the phone's finding view or the full-screen desk summary (BR7.10, W19).
  const focusCard = useCallback((findingId?: string) => {
    if (findingId) cards.current.get(findingId)?.focus();
  }, []);
  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const own = event.state as { hbcPanel?: unknown } | null;
      if (deskOpen && window.location.pathname !== DESK_ADDRESS) {
        setDeskOpen(false);
        requestAnimationFrame(() => document.getElementById(DESK_FULL_SCREEN_ID)?.focus());
      }
      if (phonePanel && own?.hbcPanel !== true) {
        setPhonePanel(false);
        requestAnimationFrame(() => focusCard(state.panel));
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [deskOpen, phonePanel, focusCard, state.panel]);

  // Next.js keeps this page mounted but hidden after a move (Activity): the phone's finding view
  // and the full screen close when it is hidden, so a return shows the report (preserving-ui-state).
  useLayoutEffect(
    () => () => {
      setPhonePanel(false);
      setDeskOpen(false);
    },
    [],
  );

  const openFinding = useCallback(
    (finding: ReportFinding) => {
      dispatch({ type: "panel", findingId: finding.findingId });
      if (!isWideNow()) {
        // The panel flag only, never an ID (BR2.4, NFR8.3).
        window.history.pushState({ hbcPanel: true }, "");
        setPhonePanel(true);
      }
      requestAnimationFrame(() => panelHeading.current?.focus());
    },
    [dispatch],
  );

  function closePhonePanel() {
    if (window.history.state?.hbcPanel === true) window.history.back();
    else {
      setPhonePanel(false);
      requestAnimationFrame(() => focusCard(state.panel));
    }
  }

  function openDesk() {
    window.history.pushState(null, "", DESK_ADDRESS);
    setDeskOpen(true);
  }

  function openLines(filterTo: "all" | "needs-look") {
    dispatch({ type: "lines-return-to", to: "/report", filter: filterTo });
    familyGo(router, "/report/lines");
  }

  async function choosePlan(answer: string): Promise<boolean> {
    try {
      await api("PUT", "/api/plan", { body: { answer } });
      return true;
    } catch {
      return false;
    }
  }

  async function retryJob() {
    setBusy(true);
    try {
      await api("POST", "/api/processing/retry");
    } catch (error) {
      if (codeOf(error) !== "JOB_RUNNING") {
        setBusy(false);
        return setView({ kind: "error" });
      }
    }
    setBusy(false);
    dispatch({ type: "estimate-start" });
    waitedForReport.current = true;
    setView({ kind: "waiting" });
    await readProgress();
  }

  async function tryAgain() {
    if (view.kind === "general" && view.retry) {
      setView({ kind: "loading" });
      return apply(await retryAfterGeneral(loaders));
    }
    setView({ kind: "loading" });
    setAttempt((n) => n + 1);
  }

  /** "I'm done" or "Discard everything" until Step 42: the ending is shown in place. */
  async function endHere(method: "DELETE" | "POST", path: string) {
    setBusy(true);
    setEndFailed(false);
    try {
      const { value } = await api(method, path, { guard: isEndedResponse });
      dispatch({ type: "end" });
      setEnded({ deleted: value.deleted });
    } catch {
      setEndFailed(true);
    } finally {
      setBusy(false);
      setDiscarding(false);
    }
  }

  if (ended) {
    return (
      <section aria-labelledby="report-ended-heading" data-testid="report-ended">
        <h1 id="report-ended-heading" className="text-2xl font-semibold">
          {t("report.ended")}
        </h1>
        <p className="mt-3" role="status" data-testid="report-ended-deletion">
          {t(ended.deleted ? "report.deleted" : "report.deletion-pending")}
        </p>
        {/* A full document load, so no left route keeps anything of this check (BR2.9). */}
        <Button
          className="mt-4"
          onClick={() => journey.end(undefined)}
          data-testid="report-start-again"
        >
          {t("report.start-again")}
        </Button>
      </section>
    );
  }

  if (deskOpen && report) {
    return (
      <DeskSummaryFull
        report={report}
        onClose={() => {
          if (window.location.pathname === DESK_ADDRESS) window.history.back();
          else setDeskOpen(false);
        }}
      />
    );
  }

  const heading = (
    <h1 id="report-heading" className="text-2xl font-semibold" data-testid="report-heading">
      {t("family.report.heading")}
    </h1>
  );

  if (view.kind === "details-needed" && !report) {
    return (
      <section aria-labelledby="report-heading" data-testid="report-details-needed">
        {heading}
        <p className="mt-4">{t("family.report.details-needed")}</p>
        <Button
          className="mt-4"
          onClick={() => familyGo(router, "/confirm")}
          data-testid="report-confirm-details"
        >
          {t("family.report.confirm-details")}
        </Button>
      </section>
    );
  }

  const longWait = view.kind === "long-wait" ? view.jobState : undefined;
  const top = (
    <>
      {state.notice && report ? (
        <div
          ref={noticeRef}
          tabIndex={-1}
          role="status"
          aria-live="polite"
          className="mt-4 rounded-lg border border-primary bg-background px-4 py-3"
          data-testid="report-notice"
        >
          <p>{state.notice}</p>
          <Button
            variant="secondary"
            className="mt-2"
            onClick={() => dispatch({ type: "notice" })}
            data-testid="report-notice-dismiss"
          >
            {t("family.report.notice.dismiss")}
          </Button>
        </div>
      ) : null}
      {report && state.waiting === "updating" ? (
        <p className="mt-4 font-semibold" role="status" data-testid="report-updating">
          {t("family.report.updating")}
        </p>
      ) : null}
      {!report && (view.kind === "waiting" || view.kind === "loading") ? (
        <p className="mt-4" role="status" data-testid="report-still-checking">
          {t(view.kind === "waiting" ? "family.report.still-checking" : "family.common.loading")}
        </p>
      ) : null}
      {job?.tooLong && jobActive ? (
        <p className="mt-4" data-testid="report-longer">
          {t("family.progress.longer")}
        </p>
      ) : null}
      {longWait ? (
        <div role="alert" className="alert-error mt-4" data-testid={`report-${longWait}`}>
          <p>
            {t(longWait === "timed-out" ? "family.progress.timed-out" : "family.progress.failed")}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() => void retryJob()}
              disabled={busy}
              data-testid="report-try-again-job"
            >
              {t("family.common.try-again")}
            </Button>
            {longWait === "timed-out" ? (
              <Button
                variant="destructive"
                onClick={() => setDiscarding(true)}
                data-testid="report-long-discard"
              >
                {t("family.shell.discard")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {view.kind === "general" ||
      view.kind === "error" ||
      (report && job && !jobActive && view.kind === "shown" && anyStillChecking(report)) ? (
        <AlertBox
          tone="error"
          text={t("family.common.something-wrong")}
          testId="report-error"
          action={{
            label: t("family.common.try-again"),
            testId: "report-try-again",
            onClick: () => void tryAgain(),
          }}
        />
      ) : null}
    </>
  );

  const all = report ? findingsOf(report) : [];
  const selectedId = state.panel ?? report?.findingsByCategory.groups[0]?.findings[0]?.findingId;
  const selected = all.find((f) => f.findingId === selectedId);
  const updating = state.waiting === "updating";

  if (phonePanel && selected && report) {
    return (
      <FindingPanel
        ref={panelHeading}
        finding={selected}
        versions={report.versions}
        headingLevel="h1"
        onClose={closePhonePanel}
      />
    );
  }

  const card = (finding: ReportFinding) => (
    <li key={finding.findingId} hidden={!matchesFilter(finding, filter)}>
      <FindingCard
        ref={(el) => {
          if (el) cards.current.set(finding.findingId, el);
          else cards.current.delete(finding.findingId);
        }}
        finding={finding}
        selected={wide && finding.findingId === selectedId}
        asButton={wide}
        updating={updating}
        onOpen={openFinding}
      />
    </li>
  );

  return (
    <section aria-labelledby="report-heading" className="flex flex-col">
      {heading}
      <StatusRegion text={announcement} testId="report-announce" />
      {top}
      {report ? (
        <article data-testid="report-content" data-revision={report.revision}>
          <SaveBar />
          <Limitations report={report} />
          <div className="lg:grid lg:grid-cols-2 lg:gap-8">
            <Summary report={report} />
            <BillBreakdown report={report} />
          </div>
          <JumpTo />
          <Part
            id="findings"
            heading={t("family.report.findings")}
            state={report.findingsByCategory.state}
          >
            <FindingFilter value={filter} onChange={setFilter} />
            <div className="lg:mt-4 lg:grid lg:grid-cols-[400px_1fr] lg:gap-8">
              <div data-testid="report-finding-list">
                {report.findingsByCategory.groups.map((group) => (
                  <section key={group.category} className="mt-4" data-testid="report-group">
                    <h3
                      className="font-semibold"
                      hidden={!group.findings.some((f) => matchesFilter(f, filter))}
                    >
                      {group.category}
                    </h3>
                    <ul className="mt-2 space-y-2">{group.findings.map(card)}</ul>
                  </section>
                ))}
                {report.findingsByCategory.folded.findings.length > 0 ? (
                  <ShowMore summary={report.findingsByCategory.folded.label} testId="report-folded">
                    <ul className="space-y-2">
                      {report.findingsByCategory.folded.findings.map(card)}
                    </ul>
                  </ShowMore>
                ) : null}
                {all.length > 0 && !all.some((f) => matchesFilter(f, filter)) ? (
                  <p className="mt-4" data-testid="report-filter-none">
                    {t("family.report.no-findings-shown")}
                  </p>
                ) : null}
              </div>
              {/* The right-hand panel from 1024 px, the first finding selected (BR7.10). */}
              {selected ? (
                <div className="mt-4 hidden lg:block" data-testid="report-side-panel">
                  <FindingPanel
                    ref={panelHeading}
                    finding={selected}
                    versions={report.versions}
                    headingLevel="h2"
                    onClose={() => focusCard(selected.findingId)}
                  />
                </div>
              ) : null}
            </div>
          </Part>
          <ChecksPart report={report} onFixWaiting={() => openLines("needs-look")} />
          <div className="mt-6 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() => openLines("all")}
              data-testid="report-fix-a-line"
            >
              {t("family.report.fix-a-line")}
            </Button>
            <Button
              variant="secondary"
              onClick={() => familyGo(router, "/upload")}
              data-testid="report-add-document"
            >
              {t("family.report.add-document")}
            </Button>
          </div>
          <Appendix report={report} />
          <DeskSummarySection
            report={report}
            onFullScreen={openDesk}
            save={<SaveBar testIdPrefix="report-desk" />}
          />
          <LettersLink report={report} onOpen={() => familyGo(router, "/report/letters")} />
          <PlanQuestion onChoose={choosePlan} />
          {endFailed ? (
            <AlertBox
              tone="error"
              text={t("family.common.something-wrong")}
              testId="report-end-failed"
            />
          ) : null}
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <Button
              onClick={() => void endHere("POST", "/api/session/finish")}
              aria-disabled={busy ? true : undefined}
              data-testid="report-finish"
            >
              {t("family.report.done")}
            </Button>
            <Button
              variant="secondary"
              onClick={() => void endHere("DELETE", "/api/session")}
              aria-disabled={busy ? true : undefined}
              data-testid="report-discard"
            >
              {t("family.shell.discard")}
            </Button>
          </div>
          <Disclaimers report={report} />
        </article>
      ) : null}
      <ConfirmDialog
        open={discarding}
        title={t("family.shell.discard")}
        text={t("family.session.discard-question")}
        confirmLabel={t("family.session.discard-confirm")}
        cancelLabel={t("family.common.cancel")}
        destructive
        onConfirm={() => void endHere("DELETE", "/api/session")}
        onCancel={() => setDiscarding(false)}
        testId="report-discard-dialog"
      />
    </section>
  );
}
