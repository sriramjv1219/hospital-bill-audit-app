// What the lease check does with a job it took over (functional-spec.md W10; BR2.3, BR2.8, BR2.9,
// BR3.3, BR5.2; NFR3.3, NFR3.4, NFR3.8; reliability-design sections 3, 4 and 8; security-design
// sections 4 and 5; Infrastructure Design R-14, R-15; code-generation Q2 for review-02 R-13;
// code-generation Step 36). The decisions are pure; the writes are one fenced session step each,
// made as `cp_operations` with the token the takeover raised, so the old holder's writes are refused.
//
// The route of an expired job:
//   - `cancel`: `stopRequested` is set. It ends `cancelled` with its held follow-up cancelled, and
//     with the release marker set no document-intake call is made (R-14): the session's deletion
//     removes the originals.
//   - `release`: the release marker is set (the reading had ended), or a job with `resumeCount` 1
//     was interrupted in its read step with files to release. A release task does the record and
//     release work (R-15), so the lease check never waits for document-intake.
//   - `cut-off`: a marked job past its 15 minutes from `startedAt` whose release a release task has
//     already tried at least once (Q2). It ends with its recorded end, or JOB_TIMEOUT, without
//     another try; document-intake's session-end deletion and clean-up job remove the originals.
//   - `decide`: everything else, in one session step: resume once from the start point of the step
//     that was running (BR5.2), or end `failed` INTERRUPTED with the held follow-up queued.
//   - `leave`: a marked job while both release tasks are busy (Q2): no takeover; the next check
//     looks again.
import "@/units/case-processing/boundary";
import type { Millis } from "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import type { JobId, SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { raiseAlert } from "@/contracts/server/log/alerts";
import {
  decideEnd,
  eventOf,
  type EndAnswer,
  type JobEnd,
} from "@/units/case-processing/executor/jobEnd";
import { jobTimedOut, type LimitDurations } from "@/units/case-processing/model/limits";
import { shownJob } from "@/units/case-processing/model/progressView";
import type { ProcessingJobRecord, RecordedEnd } from "@/units/case-processing/model/records";
import { carryForward } from "@/units/case-processing/model/retryStart";
import { ACTIVE_STATES } from "@/units/case-processing/model/states";
import {
  firstStepNotDone,
  resumedSteps,
  startPointOf,
  stateOf,
} from "@/units/case-processing/model/steps";
import { leaveIdle, queueHeldPatch, startOfJob } from "@/units/case-processing/operations/common";
import type {
  JobPatch,
  ProcessingStore,
  SessionDecision,
  SessionView,
} from "@/units/case-processing/store/store";
import { logJobEnd, logQueued, logResumed } from "@/units/case-processing/telemetry/events";

/** What the lease check does with an expired job. */
export type TakeoverRoute = "cancel" | "release" | "cut-off" | "decide" | "leave";

/** What the route is chosen from besides the job. */
export interface RouteContext {
  readonly now: Millis;
  readonly durations: LimitDurations;
  /** True when a release task already tried this job's release (this worker's memory). */
  readonly releaseTried: boolean;
  /** True when one of this worker's two release tasks is free. */
  readonly taskFree: boolean;
}

/** A job interrupted a second time in its read step with files whose release is owed (BR3.3). */
export function owesInterruptRelease(job: ProcessingJobRecord): boolean {
  return (
    !job.releaseMarker &&
    job.resumeCount >= 1 &&
    !job.originalsReleased &&
    job.runFileIds.length > 0 &&
    stateOf(job.steps, "read") !== "done"
  );
}

/** The route of an expired job (see the file comment). */
export function routeOf(job: ProcessingJobRecord, context: RouteContext): TakeoverRoute {
  if (job.stopRequested) return "cancel";
  if (job.releaseMarker) {
    const pastLimit = jobTimedOut(job.startedAt, context.now, context.durations);
    if (pastLimit && context.releaseTried) return "cut-off";
    return context.taskFree ? "release" : "leave";
  }
  if (owesInterruptRelease(job)) return context.taskFree ? "release" : "leave";
  return "decide";
}

/** The recorded end a release task records for a job of the `release` route. */
export function recordedEndOf(job: ProcessingJobRecord): RecordedEnd {
  return job.recordedEnd ?? "interrupted";
}

/**
 * The job end a recorded end stands for, once its originals were released or the cut-off applies.
 * `read-done` past the cut-off is the job's time-out: the read finished but the job did not.
 */
export function endOfRecorded(recordedEnd: RecordedEnd | undefined, patch: JobPatch): JobEnd {
  if (recordedEnd === undefined || recordedEnd === "read-done" || recordedEnd === "timed-out") {
    return { kind: "timed-out", step: "read", patch };
  }
  if (recordedEnd === "interrupted") {
    return { kind: "failed", code: "INTERRUPTED", step: "read", patch };
  }
  const code = recordedEnd.slice("failed:".length) as Extract<JobEnd, { kind: "failed" }>["code"];
  return { kind: "failed", code, step: "read", patch };
}

/** The patch that queues a taken-over job again from the step that was running (BR5.2). */
export function resumePatch(job: ProcessingJobRecord, now: Millis): JobPatch {
  const notDone = firstStepNotDone(job.steps);
  // Every step done but the end never written: the next run ends it at once, completed.
  const fromStep = notDone === undefined ? job.fromStep : startPointOf(notDone);
  const keepFiles = fromStep === "read" && job.onlyFileIds !== undefined;
  return {
    state: "queued",
    fromStep,
    onlyFileIds: keepFiles ? [...job.onlyFileIds!] : null,
    steps: notDone === undefined ? [...job.steps] : resumedSteps(job.steps, fromStep),
    currentStep: null,
    resumeCount: job.resumeCount + 1,
    requeuedAt: now,
    leaseHolder: null,
    leaseExpiresAt: null,
  };
}

/** What a takeover step decided. */
export type TakeoverAnswer =
  | { readonly kind: "resumed"; readonly jobId: JobId }
  | { readonly kind: "ended"; readonly end: JobEnd; readonly answer: EndAnswer };

/**
 * The decision of the `decide` route and of a release task after a finished read (pure): cancel
 * when a stop was asked, resume once, or end INTERRUPTED with the held follow-up queued (BR5.2).
 * `extra` joins the job's end write (the release marker cleared on the R-14 path).
 */
export function decideTakeover(
  view: SessionView,
  taken: ProcessingJobRecord,
  extra: JobPatch = {},
): SessionDecision<TakeoverAnswer> {
  const own = view.jobs.find((job) => job.jobId === taken.jobId) ?? taken;
  if (own.stopRequested) return ended(view, own, { kind: "cancelled", patch: extra });
  if (own.resumeCount === 0) {
    return {
      result: ok({ kind: "resumed", jobId: own.jobId }),
      change: { updateJobs: [{ jobId: own.jobId, patch: resumePatch(own, view.now) }] },
    };
  }
  const step = firstStepNotDone(own.steps);
  return ended(view, own, {
    kind: "failed",
    code: "INTERRUPTED",
    ...(step ? { step } : {}),
    patch: extra,
  });
}

function ended(
  view: SessionView,
  job: ProcessingJobRecord,
  end: JobEnd,
): SessionDecision<TakeoverAnswer> {
  const decision = decideEnd(view, job, end, job.runPurpose);
  if (!decision.result.ok) return { result: decision.result };
  return {
    result: ok({ kind: "ended", end, answer: decision.result.value }),
    ...(decision.change ? { change: decision.change } : {}),
  };
}

/** The decision of the cut-off (pure): the recorded end, the marker cleared (Q2). */
export function decideCutOff(
  view: SessionView,
  taken: ProcessingJobRecord,
): SessionDecision<TakeoverAnswer> {
  const own = view.jobs.find((job) => job.jobId === taken.jobId) ?? taken;
  const patch: JobPatch = { releaseMarker: false, recordedEnd: null };
  if (own.stopRequested) return ended(view, own, { kind: "cancelled", patch });
  return ended(view, own, endOfRecorded(own.recordedEnd, patch));
}

/** Logs what a takeover step changed: the resume, or the end event and a queued follow-up. */
export function logTakeover(answer: TakeoverAnswer, now: Millis, onQueued?: () => void): void {
  if (answer.kind === "resumed") {
    logResumed(answer.jobId);
    onQueued?.();
    return;
  }
  const { end, answer: decided } = answer;
  logJobEnd(decided.ended, eventOf(end), decided.ended.finishedAt ?? now);
  if (end.kind === "failed" && end.code === "INTERRUPTED") {
    raiseAlert("alert.case-processing.job-interrupted", {});
  }
  if (decided.heldQueued) {
    logQueued(decided.heldQueued);
    onQueued?.();
  }
}

/**
 * One takeover step as `cp_operations`, fenced by the takeover's token. Answers what it decided, or
 * null when the job was no longer ours (a later takeover, or the session deleted).
 */
export async function takeoverStep(
  store: ProcessingStore,
  taken: ProcessingJobRecord,
  decide: (view: SessionView, taken: ProcessingJobRecord) => SessionDecision<TakeoverAnswer>,
  onQueued?: () => void,
): Promise<Result<TakeoverAnswer | null>> {
  const answer = await store.sessionStep(
    taken.sessionId,
    {
      actor: "operations",
      work: false,
      fence: { jobId: taken.jobId, leaseToken: taken.leaseToken },
    },
    (view) => decide(view, taken),
  );
  if (!answer.ok) return answer;
  if (answer.value.kind !== "decided") return ok(null);
  const decided = answer.value.result;
  if (!decided.ok) return decided;
  logTakeover(decided.value, store.now(), onQueued);
  return ok(decided.value);
}

/** The decision of the recovery (pure): queue a held job with nothing in front (W10 step 5). */
export function decideRecovery(view: SessionView): SessionDecision<JobId | null> {
  if (view.jobs.some((job) => ACTIVE_STATES.has(job.state))) return { result: ok(null) };
  const held = view.jobs.find((job) => job.state === "held");
  if (!held) return { result: ok(null) };
  const start = carryForward(startOfJob(held), shownJob(view.jobs));
  return {
    result: ok(held.jobId),
    change: {
      processing: leaveIdle(view.processing, view.jobs, view.now),
      updateJobs: [{ jobId: held.jobId, patch: queueHeldPatch(start, view.now) }],
    },
  };
}

/** The recovery of one session: a work step, so a closed session gets nothing queued. */
export async function recoverSession(
  store: ProcessingStore,
  sessionId: SessionId,
  onQueued?: () => void,
): Promise<Result<JobId | null>> {
  const answer = await store.sessionStep(
    sessionId,
    { actor: "operations", work: true },
    decideRecovery,
  );
  if (!answer.ok) return answer;
  if (answer.value.kind !== "decided") return ok(null);
  const result = answer.value.result;
  if (!result.ok || result.value === null) return result;
  logQueued(result.value);
  onQueued?.();
  return result;
}
