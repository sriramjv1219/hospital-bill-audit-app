// The job events of case-processing (observability-design sections 1 and 5; BR8.1; NFR18.1,
// NFR18.4; CN-CP5 as extended; code-generation Steps 19 and 25). Only the contracts logger's closed
// fields: `jobId` on job events only, the step name, durations, counts and the closed-list values of
// `reasonCode`, `jobKind` and `fromStep`. Never a session ID, a file or page ID, a called unit's
// reason text or bill content (BR1.2). Each end event is sent once per job, by the write that set the
// job's final state: callers log it only when that conditional write changed the job.
import "@/units/case-processing/boundary";
import type { Millis } from "@/units/case-processing/boundary";
import type { ErrorCode } from "@/contracts/types/errors";
import type { JobId } from "@/contracts/types/ids";
import { raiseAlert } from "@/contracts/server/log/alerts";
import type { LogStep } from "@/contracts/server/log/events";
import { log } from "@/contracts/server/log/logger";
import type {
  FailureCode,
  ProcessingJobRecord,
  StepName,
} from "@/units/case-processing/model/records";

/** The reason codes a step or job event carries (the failure codes, and a refused late write). */
export type EventReason = FailureCode | "SESSION_INVALID";

/** How long a job waited since its latest entry to the queue (R-21): `requeuedAt`, else `queuedAt`. */
export function sinceLatestEntry(
  job: Pick<ProcessingJobRecord, "queuedAt" | "requeuedAt">,
  now: Millis,
): number | undefined {
  const entered = job.requeuedAt ?? job.queuedAt;
  return entered === undefined ? undefined : Math.max(0, now - entered);
}

/** `job.queued`: a job entered the queue. */
export function logQueued(jobId: JobId): void {
  log("job.queued", { jobId });
}

/** `job.claimed`: a worker claimed a job, with the wait since its latest entry to the queue. */
export function logClaimed(job: ProcessingJobRecord, now: Millis): void {
  const waited = sinceLatestEntry(job, now);
  log("job.claimed", { jobId: job.jobId, ...(waited !== undefined ? { durationMs: waited } : {}) });
}

/** `job.resumed`: a job was queued again after its worker lost the lease (the lease checker). */
export function logResumed(jobId: JobId): void {
  log("job.resumed", { jobId });
}

/** `job.step-done`: a step ended done. */
export function logStepDone(jobId: JobId, step: StepName, durationMs: number): void {
  log("job.step-done", { jobId, step, durationMs });
}

/** `job.step-failed`: a step ended failed, with its reason code. */
export function logStepFailed(
  jobId: JobId,
  step: StepName,
  durationMs: number,
  reasonCode: EventReason,
): void {
  log("job.step-failed", { jobId, step, durationMs, reasonCode });
}

/**
 * A release of an original that document-intake did not confirm (security-design section 8,
 * "Incident evidence"): `job.step-failed` on the `release-original` step with the code only. The
 * original is then deleted at session end and by document-intake's clean-up job (W4 step 5).
 */
export function logReleaseFailed(jobId: JobId, code: ErrorCode): void {
  const step: LogStep = "release-original";
  log("job.step-failed", { jobId, step, code });
}

/** `alert.case-processing.build-step-failed` on each failed or timed-out findings or report step. */
export function alertBuildStepFailed(step: StepName, reasonCode: EventReason): void {
  if (step !== "findings" && step !== "report") return;
  raiseAlert("alert.case-processing.build-step-failed", { step, reasonCode });
}

/** The end events of a job (observability-design section 1). */
export type JobEndEvent =
  | { readonly kind: "completed" }
  | { readonly kind: "failed"; readonly code: FailureCode }
  | { readonly kind: "timed-out" }
  | { readonly kind: "cancelled"; readonly code?: "SESSION_INVALID" };

/** Logs the one end event of a job; `job.completed` carries its kind, start and duration. */
export function logJobEnd(job: ProcessingJobRecord, end: JobEndEvent, now: Millis): void {
  const jobId = job.jobId;
  switch (end.kind) {
    case "completed": {
      const durationMs = sinceLatestEntry(job, now);
      log("job.completed", {
        jobId,
        jobKind: job.kind,
        fromStep: job.fromStep,
        ...(durationMs !== undefined ? { durationMs } : {}),
      });
      return;
    }
    case "failed":
      log("job.failed", { jobId, reasonCode: end.code, jobKind: job.kind, fromStep: job.fromStep });
      return;
    case "timed-out":
      log("job.timed-out", { jobId, reasonCode: "JOB_TIMEOUT", jobKind: job.kind });
      return;
    case "cancelled":
      logCancelled(jobId, end.code);
  }
}

/** `job.cancelled`: a job ended cancelled; `SESSION_INVALID` marks a refused late write. */
export function logCancelled(jobId: JobId, code?: "SESSION_INVALID"): void {
  log("job.cancelled", { jobId, ...(code ? { reasonCode: code } : {}) });
}
