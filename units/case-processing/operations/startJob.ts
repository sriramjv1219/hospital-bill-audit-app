// `startJob` (C9; functional-spec.md W1 and W2; BR1.1 to BR1.3, BR2.1 to BR2.3, BR2.8, BR2.9;
// CN-CP2, CN-CP4; NFR1.4, NFR3.8, NFR7.5; code-generation Step 19).
//
// A first start (from read, no file) queues the first run, or answers JOB_RUNNING while a job is
// queued or running. A change (from bill-model or checks, or from read with one file) is queued at
// once when nothing is queued or running, merged into the held follow-up when there is one, or
// held otherwise: the family is never told to try again later. Only a run from read asks
// document-intake for its pages, before the session step, so the session lock is held for
// milliseconds (security-design section 3). Every decision is one session step conditional on the
// session's revision (BR2.8), checked against the closed-session marker inside the lock (BR1.1).
import "@/units/case-processing/boundary";
import type { Millis } from "@/units/case-processing/boundary";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { JobId, SessionId } from "@/contracts/types/ids";
import type { PageToProcess, StartJobInput } from "@/contracts/types/interfaces/units";
import { fail, internal, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { StartJobInput as StartJobSchema } from "@/contracts/server/schemas/operations";
import { mergeStarts, startOf } from "@/units/case-processing/model/merge";
import { shownJob } from "@/units/case-processing/model/progressView";
import type { RunStart } from "@/units/case-processing/model/records";
import { carryForward } from "@/units/case-processing/model/retryStart";
import { ACTIVE_STATES } from "@/units/case-processing/model/states";
import {
  guarded,
  heldJob,
  leaveIdle,
  mergeHeldPatch,
  newProcessing,
  queuedJob,
  queueHeldPatch,
  startOfJob,
} from "@/units/case-processing/operations/common";
import type { OperationsContext } from "@/units/case-processing/operations/context";
import type {
  SessionChange,
  SessionDecision,
  SessionView,
} from "@/units/case-processing/store/store";
import { logQueued } from "@/units/case-processing/telemetry/events";

/** What a start decided, for the log line after the write. */
interface StartAnswer {
  readonly jobId: JobId;
  /** True when this write queued the job (not when it was held). */
  readonly queued: boolean;
}

/** The codes `startJob` passes on from `pagesToProcess`; anything else is the store's (CN-CP4). */
function pagesFailure(code: ErrorCode): Result<never> {
  if (code === "SESSION_INVALID") return fail("SESSION_INVALID", "the session has ended");
  if (code === "INTERNAL") return internal("document-intake failed");
  return fail("STORE_UNAVAILABLE", "the pages could not be read");
}

/** The pages a run from read would read, or the failure that stops the start (BR2.2). */
async function pagesFor(
  context: OperationsContext,
  sessionId: SessionId,
  onlyFileId: StartJobInput["onlyFileId"],
): Promise<Result<readonly PageToProcess[]>> {
  if (!context.intake) return internal("document-intake is not wired");
  const pages = await context.intake.pagesToProcess(sessionId);
  if (!pages.ok) return pagesFailure(pages.error.code);
  const kept = onlyFileId ? pages.value.filter((page) => page.fileId === onlyFileId) : pages.value;
  if (kept.length === 0) return fail("VALIDATION_FAILED", "no document is ready to check");
  return ok(kept);
}

/** The decision of one start, inside the session step (pure). */
export function decideStart(
  view: SessionView,
  input: { readonly start: RunStart; readonly first: boolean; readonly photo: boolean },
  newJobId: () => JobId,
): SessionDecision<StartAnswer> {
  const now: Millis = view.now;
  const active = view.jobs.find((job) => ACTIVE_STATES.has(job.state));
  const held = view.jobs.find((job) => job.state === "held");
  if (input.first && active) {
    return { result: fail("JOB_RUNNING", "a job is already queued or running") };
  }
  const session = view.processing;
  const photo = input.photo && !session?.photoPagesSeen ? { photoPagesSeen: true } : {};
  const base: Pick<SessionChange, "createProcessing" | "processing"> = session
    ? { processing: { ...photo, ...leaveIdle(session, view.jobs, now) } }
    : { createProcessing: newProcessing(view.sessionId, now, input.photo) };
  if (active) {
    if (held) {
      // A later change joins the held follow-up (BR2.3).
      const start = mergeStarts(startOfJob(held), input.start);
      return {
        result: ok({ jobId: held.jobId, queued: false }),
        change: { ...base, updateJobs: [{ jobId: held.jobId, patch: mergeHeldPatch(start) }] },
      };
    }
    const job = heldJob({
      jobId: newJobId(),
      sessionId: view.sessionId,
      kind: "follow-up",
      start: input.start,
    });
    return {
      result: ok({ jobId: job.jobId, queued: false }),
      change: { ...base, insertJobs: [job] },
    };
  }
  // Nothing in front: the run is queued at once, carrying a failed job's unfinished work (BR2.9).
  const carried = carryForward(input.start, shownJob(view.jobs));
  if (held) {
    // A held job left with nothing in front (a job end never completed): it takes this start and
    // is queued now, as the lease check's recovery would (BR2.3).
    const start = mergeStarts(startOfJob(held), carried);
    return {
      result: ok({ jobId: held.jobId, queued: true }),
      change: { ...base, updateJobs: [{ jobId: held.jobId, patch: queueHeldPatch(start, now) }] },
    };
  }
  const job = queuedJob(
    {
      jobId: newJobId(),
      sessionId: view.sessionId,
      kind: input.first ? "first" : "follow-up",
      start: carried,
    },
    now,
  );
  return { result: ok({ jobId: job.jobId, queued: true }), change: { ...base, insertJobs: [job] } };
}

/** `startJob` (C9). */
export function startJob(
  context: OperationsContext,
  raw: unknown,
): Promise<Result<{ jobId: JobId }>> {
  return guarded(StartJobSchema, raw, async (input) => {
    const { sessionId } = input;
    const closed = await context.store.isClosed(sessionId);
    if (!closed.ok) return closed;
    if (closed.value) return fail("SESSION_INVALID", "the session's deletion has started");
    const first = input.from === "read" && input.onlyFileId === undefined;
    let photo = false;
    if (input.from === "read") {
      const pages = await pagesFor(context, sessionId, input.onlyFileId);
      if (!pages.ok) return pages;
      photo = pages.value.some((page) => page.source === "image");
    }
    const start = startOf(input.from, input.onlyFileId);
    const answer = await context.store.sessionStep(
      sessionId,
      { actor: "operations", work: true },
      (view) => decideStart(view, { start, first, photo }, () => newId("JobId")),
    );
    if (!answer.ok) return answer;
    if (answer.value.kind === "closed") {
      return fail("SESSION_INVALID", "the session's deletion has started");
    }
    if (answer.value.kind !== "decided") return internal("an operations step was fenced");
    const result = answer.value.result;
    if (!result.ok) return result;
    if (result.value.queued) {
      logQueued(result.value.jobId);
      context.onQueued?.();
    }
    return ok({ jobId: result.value.jobId });
  });
}
