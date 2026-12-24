// `cancel` (C9; functional-spec.md W8; BR2.7, BR2.8; code-generation Step 19). One session step
// sets every queued and held job `cancelled` and raises `stopRequested` on the running job, then
// answers at once: it never waits for the worker, so session-privacy's endSession and the deletion
// stay inside their 10 s per-owner limit. The worker sees the flag at its next check point; a worker
// still in a call after the session's records are gone finds its fenced write refused (BR5.3).
// Repeating it changes nothing. It is not a work step: it still runs once deletion has started.
import "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import type { JobId, SessionId } from "@/contracts/types/ids";
import { internal, okVoid, ok } from "@/contracts/server/errors/result";
import { ids } from "@/contracts/server/schemas/primitives";
import { guarded } from "@/units/case-processing/operations/common";
import type { OperationsContext } from "@/units/case-processing/operations/context";
import type { JobPatch, SessionDecision, SessionView } from "@/units/case-processing/store/store";
import { logCancelled } from "@/units/case-processing/telemetry/events";

/** The decision of one cancel, inside the session step (pure): the jobs it ended. */
export function decideCancel(view: SessionView): SessionDecision<readonly JobId[]> {
  const updates: { jobId: JobId; patch: JobPatch }[] = [];
  const ended: JobId[] = [];
  let running = false;
  for (const job of view.jobs) {
    if (job.state === "queued" || job.state === "held") {
      updates.push({ jobId: job.jobId, patch: { state: "cancelled", finishedAt: view.now } });
      ended.push(job.jobId);
    } else if (job.state === "running") {
      running = true;
      if (!job.stopRequested) updates.push({ jobId: job.jobId, patch: { stopRequested: true } });
    }
  }
  if (updates.length === 0 || !view.processing) return { result: ok([]) };
  // With nothing left running, the session is idle from now (observability-design section 2).
  const idle = !running && view.processing.idleSince === undefined ? { idleSince: view.now } : {};
  return { result: ok(ended), change: { processing: idle, updateJobs: updates } };
}

/** The cancel step itself, shared with `deleteSessionData` (security-design section 3, step 2). */
export async function cancelSession(
  context: OperationsContext,
  sessionId: SessionId,
): Promise<Result<void>> {
  const answer = await context.store.sessionStep(
    sessionId,
    { actor: "operations", work: false },
    decideCancel,
  );
  if (!answer.ok) return answer;
  if (answer.value.kind !== "decided") return internal("an operations step was fenced");
  const result = answer.value.result;
  if (!result.ok) return result;
  for (const jobId of result.value) logCancelled(jobId);
  return okVoid();
}

/** `cancel` (C9). */
export function cancel(context: OperationsContext, raw: unknown): Promise<Result<void>> {
  return guarded(ids.SessionId, raw, (sessionId) => cancelSession(context, sessionId));
}
