// `retryJob` (C9; functional-spec.md W7; BR2.6, BR2.8, BR2.9; CN-CP4; code-generation Step 19).
// One session step: no job is NOT_FOUND; a queued, running or held job is JOB_RUNNING; a latest job
// that completed or was cancelled has nothing to retry (VALIDATION_FAILED); otherwise a job of kind
// `retry` is queued at the back of the queue from the failed job's retry start (BR2.9), which never
// reads a page that already has a result or whose original was released.
import "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import type { JobId } from "@/contracts/types/ids";
import { fail, internal, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { ids } from "@/contracts/server/schemas/primitives";
import { isPreparing, shownJob } from "@/units/case-processing/model/progressView";
import { retryStartOf } from "@/units/case-processing/model/retryStart";
import { guarded, leaveIdle, queuedJob } from "@/units/case-processing/operations/common";
import type { OperationsContext } from "@/units/case-processing/operations/context";
import type { SessionDecision, SessionView } from "@/units/case-processing/store/store";
import { logQueued } from "@/units/case-processing/telemetry/events";

/** The decision of one retry, inside the session step (pure). */
export function decideRetry(view: SessionView, newJobId: () => JobId): SessionDecision<JobId> {
  const latest = shownJob(view.jobs);
  if (view.jobs.length === 0 || (!latest && !isPreparing(view.jobs))) {
    return { result: fail("NOT_FOUND", "no job for this session") };
  }
  if (isPreparing(view.jobs)) {
    return { result: fail("JOB_RUNNING", "a job is queued, running or held") };
  }
  const start = latest ? retryStartOf(latest) : undefined;
  if (!start) return { result: fail("VALIDATION_FAILED", "nothing to retry") };
  const job = queuedJob(
    { jobId: newJobId(), sessionId: view.sessionId, kind: "retry", start },
    view.now,
  );
  return {
    result: ok(job.jobId),
    change: { processing: leaveIdle(view.processing, view.jobs, view.now), insertJobs: [job] },
  };
}

/** `retryJob` (C9). */
export function retryJob(
  context: OperationsContext,
  raw: unknown,
): Promise<Result<{ jobId: JobId }>> {
  return guarded(ids.SessionId, raw, async (sessionId) => {
    const answer = await context.store.sessionStep(
      sessionId,
      { actor: "operations", work: true },
      (view) => decideRetry(view, () => newId("JobId")),
    );
    if (!answer.ok) return answer;
    if (answer.value.kind === "closed") {
      return fail("SESSION_INVALID", "the session's deletion has started");
    }
    if (answer.value.kind !== "decided") return internal("an operations step was fenced");
    const result = answer.value.result;
    if (!result.ok) return result;
    logQueued(result.value);
    context.onQueued?.();
    return ok({ jobId: result.value });
  });
}
