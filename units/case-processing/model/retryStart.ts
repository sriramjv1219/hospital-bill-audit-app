// A failed or timed-out job's retry start (BR2.9; functional-spec.md W7 step 2 and the read-step
// outcome table in section 7; code-generation Step 7). Pure. It is carried into the next run of the
// session: a retry, a released follow-up or a new change.
import "@/units/case-processing/boundary";
import type { ProcessingJobRecord, RunStart } from "@/units/case-processing/model/records";
import { mergeStarts } from "@/units/case-processing/model/merge";
import { firstStepNotDone, startPointOf, stateOf } from "@/units/case-processing/model/steps";

/** What the retry start is worked out from. */
export type RetrySource = Pick<
  ProcessingJobRecord,
  "state" | "steps" | "originalsReleased" | "onlyFileIds"
>;

/**
 * The retry start of a failed or timed-out job, or undefined for any other (a completed or cancelled
 * job adds nothing):
 * - read, with its file list, when its read step did not finish and its originals were not released
 *   (`pagesToProcess` failed, or the rules were unavailable before reading: nothing was read);
 * - bill-model when the read step did not finish but its originals were released (every page then
 *   has a recorded result, BR3.3), or when bill-model is the first step not done;
 * - checks when checks, findings or report is the first step not done.
 */
export function retryStartOf(job: RetrySource): RunStart | undefined {
  if (job.state !== "failed" && job.state !== "timed-out") return undefined;
  if (stateOf(job.steps, "read") !== "done") {
    if (job.originalsReleased) return { fromStep: "bill-model" };
    return job.onlyFileIds !== undefined
      ? { fromStep: "read", onlyFileIds: [...job.onlyFileIds] }
      : { fromStep: "read" };
  }
  const next = firstStepNotDone(job.steps);
  if (next === undefined) return undefined;
  return { fromStep: startPointOf(next) };
}

/** A new run's start with the latest job's unfinished work carried in (BR2.9). */
export function carryForward(start: RunStart, latest: RetrySource | undefined): RunStart {
  const retry = latest ? retryStartOf(latest) : undefined;
  return retry ? mergeStarts(start, retry) : start;
}
