// What progress shows (BR6.1 to BR6.3; functional-spec.md W9; code-generation Step 7). Pure.
// Progress describes the queued or running job, else the finished job with the latest `queuedAt`;
// a held job is never shown (it is answered as the job it waits behind), and a job that was never
// queued is never the latest. `tooLong` compares the time since the shown job was queued with what
// the family is waiting for: 5 minutes typed and 10 photographed while no first look is ready, then
// 15. `isPreparing` is true while any job is queued, running or held. Nothing here writes.
import "@/units/case-processing/boundary";
import type { Millis } from "@/units/case-processing/boundary";
import type { Progress } from "@/contracts/types/shapes";
import type { ProcessingDurations } from "@/contracts/server/config/processingConfig";
import {
  STEP_NAMES,
  type ProcessingJobRecord,
  type SessionProcessingRecord,
} from "@/units/case-processing/model/records";
import { ACTIVE_STATES, isFinal, PREPARING_STATES } from "@/units/case-processing/model/states";
import { stateOf } from "@/units/case-processing/model/steps";

/** The durations `tooLong` reads. */
export type ProgressDurations = Pick<
  ProcessingDurations,
  "tooLongTyped" | "tooLongPhoto" | "tooLongAfterFirstLook"
>;

/** The job progress shows, or undefined when the session has none to show (BR6.1). */
export function shownJob(jobs: readonly ProcessingJobRecord[]): ProcessingJobRecord | undefined {
  const active = jobs.find((job) => ACTIVE_STATES.has(job.state));
  if (active) return active;
  let latest: ProcessingJobRecord | undefined;
  for (const job of jobs) {
    if (!isFinal(job.state) || job.queuedAt === undefined) continue;
    if (
      !latest ||
      job.queuedAt > latest.queuedAt! ||
      (job.queuedAt === latest.queuedAt && job.jobId > latest.jobId)
    ) {
      latest = job;
    }
  }
  return latest;
}

/** The expected wait for what the family is waiting for (BR6.2). */
export function expectedWaitMs(
  session: Pick<SessionProcessingRecord, "firstLookReadyAt" | "photoPagesSeen"> | undefined,
  d: ProgressDurations,
): number {
  if (session?.firstLookReadyAt !== undefined) return d.tooLongAfterFirstLook;
  return session?.photoPagesSeen ? d.tooLongPhoto : d.tooLongTyped;
}

/** `tooLong` for the shown job (BR6.2): waited longer than expected; false for a finished job. */
export function tooLong(
  job: Pick<ProcessingJobRecord, "state" | "queuedAt">,
  session: Pick<SessionProcessingRecord, "firstLookReadyAt" | "photoPagesSeen"> | undefined,
  now: Millis,
  d: ProgressDurations,
): boolean {
  if (!ACTIVE_STATES.has(job.state) || job.queuedAt === undefined) return false;
  return now - job.queuedAt > expectedWaitMs(session, d);
}

/** True while the session has a queued, running or held job (BR6.3). */
export function isPreparing(jobs: readonly Pick<ProcessingJobRecord, "state">[]): boolean {
  return jobs.some((job) => PREPARING_STATES.has(job.state));
}

/** The C1 Progress answer, or undefined when the session has no job to show (NOT_FOUND). */
export function progressOf(
  session: SessionProcessingRecord | undefined,
  jobs: readonly ProcessingJobRecord[],
  now: Millis,
  d: ProgressDurations,
): Progress | undefined {
  const job = shownJob(jobs);
  if (!job || job.state === "held") return undefined;
  return {
    jobState: job.state,
    steps: STEP_NAMES.map((step) => ({ step, state: stateOf(job.steps, step) })),
    reportReady: session?.reportReadyAt !== undefined,
    tooLong: tooLong(job, session, now, d),
    firstLookReady: session?.firstLookReadyAt !== undefined,
    failedPages: job.failedPages,
  };
}
