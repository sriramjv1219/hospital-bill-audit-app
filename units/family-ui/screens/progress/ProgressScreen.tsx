"use client";
// M4 Reading your bill, then the first look (W12, W13; US3.2, US3.3, US3.9; BR5.1 to BR5.5; FD
// R-12; S9 to S11, S39; AC3.9.1 to AC3.9.4). The provider's one poll keeps the job in the store;
// this screen draws it. `reportReady` is checked first: true goes to `/report` and announces "Full
// report ready". The first look is read only when `firstLookReady` is true and `reportReady` false.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { FirstLook } from "@/contracts/types/shapes";
import { t, tf } from "@/text/catalogue";
import { api } from "@/units/family-ui/api/api";
import { isFamilyError } from "@/units/family-ui/api/errors";
import { isEndedResponse, isFirstLook } from "@/units/family-ui/api/guards";
import { estimateLine } from "@/units/family-ui/journey/estimate";
import { familyGo } from "@/units/family-ui/journey/familyGo";
import { useJourney } from "@/units/family-ui/journey/JourneyProvider";
import { useScreenMarks } from "@/units/family-ui/journey/useScreenMarks";
import { isActive } from "@/units/family-ui/journey/useProgressPoll";
import { AlertBox } from "@/units/family-ui/parts/AlertBox";
import { ConfirmDialog } from "@/units/family-ui/parts/ConfirmDialog";
import { StatusRegion } from "@/units/family-ui/parts/StatusRegion";
import { FirstLookCard } from "./FirstLookCard";
import { MILESTONES, milestoneStateKey, milestoneStates } from "./milestones";

/** How often the estimate line is worked out again while the job runs. */
export const ESTIMATE_TICK_MS = 5_000;

function codeOf(error: unknown): string {
  return isFamilyError(error) ? error.code : "INTERNAL";
}

/** M4. */
export function ProgressScreen() {
  const router = useRouter();
  const { state, dispatch, end, readProgress } = useJourney();
  const job = state.job;
  const [look, setLook] = useState<FirstLook | undefined>();
  const [failed, setFailed] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [discarding, setDiscarding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const lastStates = useRef<string | undefined>(undefined);
  const announcedLook = useRef(false);
  const lookRead = useRef(false);
  useScreenMarks(job !== undefined);

  // One read on mount (and on "Try again"); the provider's poll then runs while the job runs.
  useEffect(() => {
    let live = true;
    void readProgress().then((read) => {
      if (!live) return;
      // No processing yet (BR5.6; S39): back to the upload screen.
      if (read.kind === "not-found") return familyGo(router, "/upload", { replace: true });
      if (read.kind === "failed" && read.code === "GATE_NOT_PASSED") {
        return familyGo(router, "/consent", { replace: true });
      }
      if (read.kind === "failed") setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [readProgress, router, attempt]);

  // `reportReady` first (FD R-12): straight to the report, announcing "Full report ready".
  useEffect(() => {
    if (job?.reportReady) familyGo(router, "/report");
  }, [job?.reportReady, router]);

  // The first look, only while `firstLookReady` is true and `reportReady` false.
  useEffect(() => {
    if (!job?.firstLookReady || job.reportReady || lookRead.current) return;
    lookRead.current = true;
    let live = true;
    void api("GET", "/api/first-look", { guard: isFirstLook }).then(
      ({ value }) => {
        if (!live) return;
        setLook(value);
        if (!announcedLook.current) {
          announcedLook.current = true;
          setAnnouncement(t("family.progress.first-look-ready"));
        }
      },
      (error: unknown) => {
        lookRead.current = false;
        // 409 keeps polling; a 404 means the full report came first: read progress once more.
        if (live && codeOf(error) === "NOT_FOUND") void readProgress();
      },
    );
    return () => {
      live = false;
    };
  }, [job?.firstLookReady, job?.reportReady, readProgress]);

  // Milestone changes are announced politely, and nothing else (AC3.2.6).
  useEffect(() => {
    if (!job) return;
    const states = milestoneStates(job);
    const key = states.join(",");
    if (lastStates.current !== undefined && lastStates.current !== key) {
      const before = lastStates.current.split(",");
      const changed = states.findIndex((s, i) => s !== before[i]);
      if (changed >= 0) {
        setAnnouncement(
          tf("family.progress.milestone-state", {
            name: t(MILESTONES[changed]!.label),
            state: t(milestoneStateKey(states[changed]!)),
          }),
        );
      }
    }
    lastStates.current = key;
  }, [job]);

  const running = isActive(job);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), ESTIMATE_TICK_MS);
    return () => clearInterval(timer);
  }, [running]);

  async function retry() {
    setBusy(true);
    try {
      await api("POST", "/api/processing/retry");
    } catch (error) {
      // 409: a job already runs, so the poll simply continues.
      if (codeOf(error) !== "JOB_RUNNING") {
        setBusy(false);
        return setFailed(true);
      }
    }
    setBusy(false);
    lookRead.current = false;
    dispatch({ type: "estimate-start" });
    await readProgress();
  }

  async function discard() {
    setBusy(true);
    try {
      const { value } = await api("DELETE", "/api/session", { guard: isEndedResponse });
      end(value.deleted ? "discarded" : "discarded-deleting");
    } catch {
      setBusy(false);
      setDiscarding(false);
      setFailed(true);
    }
  }

  const photoSent = state.uploads.knowsAllFiles
    ? state.uploads.files.some((f) => f.mediaKind === "photo")
    : undefined;
  const estimate =
    job && running
      ? estimateLine(
          {
            firstLookReady: job.firstLookReady,
            tooLong: job.tooLong,
            ...(photoSent === undefined ? {} : { photoSent }),
          },
          state.estimateStart ?? now,
          now,
        )
      : undefined;
  const states = job ? milestoneStates(job) : [];
  const showLook = look !== undefined && job?.firstLookReady && !job.reportReady;

  return (
    <section aria-labelledby="progress-heading">
      <h1 id="progress-heading" className="text-2xl font-semibold" data-testid="progress-heading">
        {t(showLook ? "family.progress.first-look-heading" : "family.progress.heading")}
      </h1>
      {failed ? (
        <AlertBox
          tone="error"
          text={t("family.common.something-wrong")}
          testId="progress-error"
          action={{
            label: t("family.common.try-again"),
            testId: "progress-error-retry",
            onClick: () => {
              setFailed(false);
              setAttempt((n) => n + 1);
            },
          }}
        />
      ) : null}
      {job === undefined && !failed ? <p className="mt-4">{t("family.common.loading")}</p> : null}
      {job ? (
        <ol className="mt-4 space-y-2" data-testid="progress-milestones">
          {MILESTONES.map((m, i) => (
            <li
              key={m.name}
              className="card flex justify-between gap-4"
              data-testid={`progress-milestone-${m.name}`}
            >
              <span>{t(m.label)}</span>
              <span className="font-medium" data-testid={`progress-milestone-${m.name}-state`}>
                {t(milestoneStateKey(states[i]!))}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      {estimate ? (
        <p className="mt-4" data-testid="progress-estimate">
          {estimate.kind === "longer"
            ? t("family.progress.longer")
            : estimate.minutes === 1
              ? t("family.progress.estimate-one")
              : tf("family.progress.estimate", { minutes: estimate.minutes })}
        </p>
      ) : null}
      {job && job.failedPages > 0 ? (
        <p className="mt-4" data-testid="progress-failed-pages">
          {t("family.progress.failed-pages")}
        </p>
      ) : null}
      {job?.jobState === "timed-out" || job?.jobState === "failed" ? (
        <div role="alert" className="alert-error mt-4" data-testid={`progress-${job.jobState}`}>
          <p>
            {t(
              job.jobState === "timed-out" ? "family.progress.timed-out" : "family.progress.failed",
            )}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() => void retry()}
              disabled={busy}
              data-testid="progress-try-again"
            >
              {t("family.common.try-again")}
            </Button>
            {job.jobState === "timed-out" ? (
              <Button
                variant="destructive"
                onClick={() => setDiscarding(true)}
                data-testid="progress-discard"
              >
                {t("family.shell.discard")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {showLook ? <FirstLookCard look={look} /> : null}
      <StatusRegion
        text={job?.reportReady ? t("family.progress.full-ready") : announcement}
        testId="progress-announce"
      />
      <ConfirmDialog
        open={discarding}
        title={t("family.shell.discard")}
        text={t("family.session.discard-question")}
        confirmLabel={t("family.session.discard-confirm")}
        cancelLabel={t("family.common.cancel")}
        destructive
        onConfirm={() => void discard()}
        onCancel={() => setDiscarding(false)}
        testId="progress-discard-dialog"
      />
    </section>
  );
}
