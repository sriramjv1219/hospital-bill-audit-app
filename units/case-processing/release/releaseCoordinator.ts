// Releasing a job's originals once its reading ends (BR3.3; FR2.3; NFR8.3, NFR8.4, NFR3.4;
// security-design section 5; Infrastructure Design R-14; code-generation Step 23). Four steps:
//   1. Mark: a fenced job write sets `releaseMarker` and `recordedEnd` (how the reading ended). A
//      worker refused here has lost its lease and releases nothing.
//   2. Record: every page of `runFileIds` with no recorded result is recorded failed with
//      document-intake, and a page whose result could not be recorded gets one more try (NFR8.4).
//   3. Release: `releaseOriginal` for every file in `runFileIds`, whatever the outcome; a failure is
//      logged with its code only, and document-intake's session-end deletion and clean-up job
//      remove what is left (W4 step 5).
//   4. End: one write sets `originalsReleased`, clears the marker and applies the recorded end. The
//      caller makes it: for `read-done` the read step is done; any other end ends the job, with the
//      held follow-up queued in the same session step (W3 step 9).
// Steps 2 and 3 are safe to repeat: document-intake answers both by the page's or file's current
// state. It is never used on cancellation: the session's deletion removes the originals. Each call
// is raced against the release limit, so a hung call never holds the job past it.
import "@/units/case-processing/boundary";
import type { Millis } from "@/units/case-processing/boundary";
import type { FileId, PageId } from "@/contracts/types/ids";
import type { PageToProcess, RecordReadResultsInput } from "@/contracts/types/interfaces/units";
import { log } from "@/contracts/server/log/logger";
import { raceDeadline } from "@/units/case-processing/executor/deadline";
import type { JobRun, JobRunDeps } from "@/units/case-processing/executor/jobRun";
import type { RecordedEnd } from "@/units/case-processing/model/records";
import type { IntakePort } from "@/units/case-processing/ports";
import type { JobPatch } from "@/units/case-processing/store/store";
import { logReleaseFailed } from "@/units/case-processing/telemetry/events";

/** What the coordinator needs. */
export interface ReleaseDeps extends JobRunDeps {
  readonly intake: Pick<IntakePort, "pagesToProcess" | "recordReadResults" | "releaseOriginal">;
}

/** What the read step hands over: the pages it knows and the results document-intake refused. */
export interface ReleaseInput {
  /** The run's pages; when absent (a takeover), they are asked for again and kept to `runFileIds`. */
  readonly pages?: readonly PageToProcess[];
  /** Read results whose `recordReadResults` failed: retried once (NFR8.4). */
  readonly unrecorded?: readonly RecordReadResultsInput[];
}

/** The fields of the end write every release makes (step 4). */
export const RELEASED: JobPatch = Object.freeze({
  originalsReleased: true,
  releaseMarker: false,
  recordedEnd: null,
});

/** Step 1: the mark. False when the worker's lease is gone: then nothing is released. */
export function markRelease(run: JobRun, recordedEnd: RecordedEnd): Promise<boolean> {
  return run.write({ releaseMarker: true, recordedEnd });
}

async function pagesOfRun(
  run: JobRun,
  deps: ReleaseDeps,
  input: ReleaseInput,
  deadline: Millis,
): Promise<readonly PageToProcess[]> {
  if (input.pages) return input.pages;
  const sessionId = run.job.sessionId;
  const asked = await raceDeadline(
    () => deps.intake.pagesToProcess(sessionId),
    deadline,
    deps.clock,
    deps.sleep,
  );
  if (asked.kind === "late" || !asked.result.ok) return [];
  const files = new Set<FileId>(run.job.runFileIds);
  return asked.result.value.filter((page) => files.has(page.fileId));
}

/** Step 2: records every unanswered page failed, retries refused results once; false when lost. */
async function recordUnanswered(
  run: JobRun,
  deps: ReleaseDeps,
  input: ReleaseInput,
  deadline: Millis,
): Promise<boolean> {
  const sessionId = run.job.sessionId;
  const answered = new Set<PageId>(run.job.pagesAnswered);
  const files = new Set<FileId>(run.job.runFileIds);
  const unanswered = (await pagesOfRun(run, deps, input, deadline)).filter(
    (page) => files.has(page.fileId) && !answered.has(page.pageId),
  );
  const record = (result: RecordReadResultsInput) =>
    raceDeadline(() => deps.intake.recordReadResults(result), deadline, deps.clock, deps.sleep);
  await Promise.all([
    ...unanswered.map((page) => record({ sessionId, pageId: page.pageId, readState: "failed" })),
    ...(input.unrecorded ?? []).map((result) => record(result)),
  ]);
  if (unanswered.length === 0) return !run.lost;
  return run.write({
    pagesAnswered: [...run.job.pagesAnswered, ...unanswered.map((page) => page.pageId)],
    failedPages: run.job.failedPages + unanswered.length,
  });
}

/** Step 3: releases every file of `runFileIds`; a failure is logged with its code. */
async function releaseFiles(run: JobRun, deps: ReleaseDeps, deadline: Millis): Promise<void> {
  const { jobId, sessionId } = run.job;
  await Promise.all(
    run.job.runFileIds.map(async (fileId) => {
      const released = await raceDeadline(
        () => deps.intake.releaseOriginal({ sessionId, fileId }),
        deadline,
        deps.clock,
        deps.sleep,
      );
      if (released.kind === "late") logReleaseFailed(jobId, "SERVICE_UNAVAILABLE");
      else if (!released.result.ok) logReleaseFailed(jobId, released.result.error.code);
      else log("original.released", { jobId });
    }),
  );
}

/**
 * Steps 1 to 3 for a job whose reading ended with `recordedEnd`. True when the caller may make the
 * end write (step 4, with {@link RELEASED}); false when the lease was lost on the way.
 */
export async function releaseOriginals(
  run: JobRun,
  deps: ReleaseDeps,
  recordedEnd: RecordedEnd,
  input: ReleaseInput = {},
): Promise<boolean> {
  if (!(await markRelease(run, recordedEnd))) return false;
  const deadline = run.now() + deps.settings.durations.releaseTaskLimit;
  if (!(await recordUnanswered(run, deps, input, deadline))) return false;
  await releaseFiles(run, deps, deadline);
  return !run.lost;
}
