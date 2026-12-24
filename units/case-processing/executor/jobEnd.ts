// Ending a job (functional-spec.md W3 steps 7 to 9 and W6 step 4; BR2.3, BR2.8, BR2.9, BR3.6,
// BR3.9; observability-design sections 1 and 2; code-generation Step 21). Every job end is one
// fenced session step that, together:
//   - sets the job's final state, `finishedAt`, its steps (the step that was running is failed on a
//     failure or time-out, and back to pending on a cancel) and its failure code;
//   - for `completed`, sets `firstLookReadyAt` if unset and, for a `full` run, `reportReadyAt`;
//   - queues the session's held follow-up at the back of the queue, its start merged with this
//     job's unfinished work (BR2.9), or cancels it when this job was cancelled;
//   - marks the session idle when nothing is left queued, running or held.
// Because deciding and writing are one step conditional on the session's revision, a change cannot
// be held at the moment the job in front ends and then be left behind (BR2.8). The end event is
// logged only when this write changed the job.
import "@/units/case-processing/boundary";
import type { Millis } from "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import type { JobId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import type {
  FailureCode,
  ProcessingJobRecord,
  RunPurpose,
  SessionProcessingRecord,
  StepName,
  StepStatus,
} from "@/units/case-processing/model/records";
import { carryForward } from "@/units/case-processing/model/retryStart";
import { startOfJob } from "@/units/case-processing/operations/common";
import { applyPatch } from "@/units/case-processing/store/grants";
import type {
  JobPatch,
  ProcessingStore,
  SessionDecision,
  SessionPatch,
  SessionView,
  StoreActor,
} from "@/units/case-processing/store/store";
import { logJobEnd, logQueued, type JobEndEvent } from "@/units/case-processing/telemetry/events";
import { logMilestones } from "@/units/case-processing/telemetry/milestones";

/** How a job ends. */
export type JobEnd = (
  | { readonly kind: "completed" }
  | { readonly kind: "failed"; readonly code: FailureCode; readonly step?: StepName }
  | { readonly kind: "timed-out"; readonly step?: StepName }
  | { readonly kind: "cancelled" }
) & {
  /** Fields that join the end write: the release's (`originalsReleased`, the marker cleared). */
  readonly patch?: JobPatch;
};

/** What the end decided, for the logs after the write. */
export interface EndAnswer {
  readonly ended: ProcessingJobRecord;
  readonly heldQueued?: JobId;
  readonly firstLook: boolean;
  readonly report: boolean;
  readonly processing?: SessionProcessingRecord;
}

/** The steps of a job as it ends: the open step failed (or pending again on a cancel). */
export function endSteps(steps: readonly StepStatus[], end: JobEnd, now: Millis): StepStatus[] {
  const failedStep = end.kind === "failed" || end.kind === "timed-out" ? end.step : undefined;
  return steps.map((status) => {
    const open = status.state === "running" || status.step === failedStep;
    if (!open || status.state === "done") return status;
    if (end.kind === "cancelled" || end.kind === "completed") {
      return { step: status.step, state: "pending" };
    }
    return {
      step: status.step,
      state: "failed",
      ...(status.startedAt !== undefined ? { startedAt: status.startedAt } : {}),
      endedAt: now,
    };
  });
}

function finalPatch(job: ProcessingJobRecord, end: JobEnd, now: Millis): JobPatch {
  const code: FailureCode | undefined =
    end.kind === "failed" ? end.code : end.kind === "timed-out" ? "JOB_TIMEOUT" : undefined;
  return {
    state: end.kind,
    finishedAt: now,
    steps: endSteps(job.steps, end, now),
    currentStep: null,
    ...(code ? { failureCode: code } : {}),
    ...end.patch,
  };
}

/** The decision of one job end, inside its fenced session step (pure). */
export function decideEnd(
  view: SessionView,
  job: ProcessingJobRecord,
  end: JobEnd,
  purpose: RunPurpose | undefined,
): SessionDecision<EndAnswer> {
  const now = view.now;
  const own = view.jobs.find((j) => j.jobId === job.jobId) ?? job;
  const patch = finalPatch({ ...own, steps: job.steps }, end, now);
  const ended = applyPatch(own, patch);
  const updates: { jobId: JobId; patch: JobPatch }[] = [{ jobId: job.jobId, patch }];
  const held = view.jobs.find((j) => j.state === "held");
  let heldQueued: JobId | undefined;
  if (held && end.kind === "cancelled") {
    updates.push({ jobId: held.jobId, patch: { state: "cancelled", finishedAt: now } });
  } else if (held) {
    const start = carryForward(startOfJob(held), ended);
    updates.push({
      jobId: held.jobId,
      patch: {
        state: "queued",
        queuedAt: now,
        fromStep: start.fromStep,
        onlyFileIds: start.onlyFileIds ? [...start.onlyFileIds] : null,
      },
    });
    heldQueued = held.jobId;
  }
  const session = view.processing;
  const processing: SessionPatch = {};
  const ready: Partial<Record<"firstLookReadyAt" | "reportReadyAt", Millis>> = {};
  const firstLook = end.kind === "completed" && session?.firstLookReadyAt === undefined;
  const report =
    end.kind === "completed" && purpose === "full" && session?.reportReadyAt === undefined;
  if (firstLook) ready.firstLookReadyAt = now;
  if (report) ready.reportReadyAt = now;
  const idle = !heldQueued && session && session.idleSince === undefined ? { idleSince: now } : {};
  Object.assign(processing, ready, idle);
  return {
    result: ok({
      ended,
      ...(heldQueued ? { heldQueued } : {}),
      firstLook,
      report,
      ...(session ? { processing: { ...session, ...ready } } : {}),
    }),
    change: { processing, updateJobs: updates },
  };
}

/** The end event a job end logs. */
export function eventOf(end: JobEnd): JobEndEvent {
  if (end.kind === "failed") return { kind: "failed", code: end.code };
  return { kind: end.kind };
}

/**
 * Writes a job's end as one fenced session step and logs what it changed. Answers true when the end
 * was written; false when the worker's lease was gone (nothing written, nothing logged). The
 * executor and a release task end a job as `cp_job`; the lease check ends one it took over as
 * `cp_operations` (security-design section 4).
 */
export async function endJob(
  store: ProcessingStore,
  job: ProcessingJobRecord,
  end: JobEnd,
  purpose: RunPurpose | undefined,
  onQueued?: () => void,
  actor: StoreActor = "job",
): Promise<Result<boolean>> {
  const answer = await store.sessionStep(
    job.sessionId,
    { actor, work: false, fence: { jobId: job.jobId, leaseToken: job.leaseToken } },
    (view) => decideEnd(view, job, end, purpose),
  );
  if (!answer.ok) return answer;
  if (answer.value.kind !== "decided") return ok(false);
  const decided = answer.value.result;
  if (!decided.ok) return decided;
  const { ended, heldQueued, processing } = decided.value;
  const now = ended.finishedAt ?? store.now();
  logJobEnd(ended, eventOf(end), now);
  if (processing) logMilestones(processing, decided.value, now);
  if (heldQueued) {
    logQueued(heldQueued);
    onQueued?.();
  }
  return ok(true);
}
