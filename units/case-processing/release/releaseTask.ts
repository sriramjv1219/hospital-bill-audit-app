// The release task (BR3.3, BR5.2; NFR3.4, NFR8.3, NFR8.4; security-design section 5;
// Infrastructure Design R-15; code-generation Q2 for review-02 R-13; code-generation Step 36).
//
// The lease check hands a job it took over to a release task instead of doing the record and
// release work itself, so one hung document-intake call never delays another job's resume. A
// worker runs at most two at a time. While a task runs, the worker's lease keeper renews the job's
// lease; the task has a 60 s limit in all (scaled). At the limit it stops writing and stops renewing,
// so the lease runs out within 45 s and a later check hands the job to a new task (or, past the
// job's 15 minutes and after this try, ends it without another try: the cut-off).
//
// A task repeats the coordinator's steps 1 to 3 (mark, record, release) on the job with the
// takeover's token, then applies the recorded end in step 4:
//   - `read-done`: the read step done with `originalsReleased` set, then BR5.2 in one session step:
//     resume once from bill-model, or end `failed` INTERRUPTED on a second loss, or `cancelled` if a
//     stop was asked meanwhile;
//   - any other: the job ends with it, the held follow-up queued in the same session step.
// Both document-intake steps are safe to repeat: they answer by the page's or file's current state.
import "@/units/case-processing/boundary";
import {
  realSleep,
  systemClock,
  type ProcessingClock,
  type Sleep,
} from "@/units/case-processing/boundary";
import type { ProcessingSettings } from "@/contracts/server/config/processingConfig";
import type { JobId } from "@/contracts/types/ids";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { log, logFault } from "@/contracts/server/log/logger";
import { endJob } from "@/units/case-processing/executor/jobEnd";
import { JobRun } from "@/units/case-processing/executor/jobRun";
import type { ProcessingJobRecord, RecordedEnd } from "@/units/case-processing/model/records";
import type { IntakePort } from "@/units/case-processing/ports";
import { RELEASED, releaseOriginals } from "@/units/case-processing/release/releaseCoordinator";
import type { ProcessingStore } from "@/units/case-processing/store/store";
import { logReleaseFailed } from "@/units/case-processing/telemetry/events";
import type { LeaseKeeper } from "@/units/case-processing/worker/leaseKeeper";
import {
  decideTakeover,
  endOfRecorded,
  takeoverStep,
} from "@/units/case-processing/worker/recovery";

/** Release tasks one worker runs at once (R-15). */
export const RELEASE_TASKS_PER_WORKER = 2;

/** How a release task ended. */
export type ReleaseTaskOutcome = "released" | "lost" | "limit";

/** What the release tasks are built with. */
export interface ReleaseTasksDeps {
  readonly store: ProcessingStore;
  readonly settings: ProcessingSettings;
  readonly intake: Pick<IntakePort, "pagesToProcess" | "recordReadResults" | "releaseOriginal">;
  readonly keeper: Pick<LeaseKeeper, "track">;
  readonly clock?: ProcessingClock;
  readonly sleep?: Sleep;
  /** Told when a task's end queued a job (the resume or a held follow-up). */
  readonly onQueued?: () => void;
  /** Told when a task ends (tests). */
  readonly onDone?: (jobId: JobId, outcome: ReleaseTaskOutcome) => void;
  readonly capacity?: number;
}

/** One worker's release tasks. */
export class ReleaseTasks {
  private readonly running = new Map<JobId, Promise<ReleaseTaskOutcome>>();
  private readonly tried = new Set<JobId>();
  private readonly clock: ProcessingClock;
  private readonly sleep: Sleep;
  private readonly capacity: number;

  constructor(private readonly deps: ReleaseTasksDeps) {
    this.clock = deps.clock ?? systemClock;
    this.sleep = deps.sleep ?? realSleep;
    this.capacity = deps.capacity ?? RELEASE_TASKS_PER_WORKER;
  }

  /** True while a task slot is free. */
  get free(): boolean {
    return this.running.size < this.capacity;
  }

  /** Tasks running now. */
  get size(): number {
    return this.running.size;
  }

  /** True once this worker started a release task for the job (Q2: at least one try). */
  hasTried(jobId: JobId): boolean {
    return this.tried.has(jobId);
  }

  /** True while a task works on the job. */
  isRunning(jobId: JobId): boolean {
    return this.running.has(jobId);
  }

  /**
   * Starts a task on a job just taken over (its token current, its lease fresh). False when both
   * slots are busy or a task already works on the job: then nothing is started.
   */
  start(taken: ProcessingJobRecord, recordedEnd: RecordedEnd): boolean {
    if (!this.free || this.running.has(taken.jobId)) return false;
    this.tried.add(taken.jobId);
    const task = this.runTask(taken, recordedEnd)
      .catch((error: unknown): ReleaseTaskOutcome => {
        logFault("unit.fault", error, { jobId: taken.jobId });
        return "lost";
      })
      .then((outcome) => {
        this.running.delete(taken.jobId);
        this.deps.onDone?.(taken.jobId, outcome);
        return outcome;
      });
    this.running.set(taken.jobId, task);
    return true;
  }

  /** Resolves once every running task has ended. */
  async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.all([...this.running.values()]);
  }

  private async runTask(
    taken: ProcessingJobRecord,
    recordedEnd: RecordedEnd,
  ): Promise<ReleaseTaskOutcome> {
    const lease = this.deps.keeper.track(taken.jobId, taken.leaseToken);
    const limit = new AbortController();
    const run = new JobRun(
      {
        store: this.deps.store,
        clock: this.clock,
        sleep: this.sleep,
        settings: this.deps.settings,
      },
      taken,
      AbortSignal.any([lease.signal, limit.signal]),
    );
    const timer = new AbortController();
    try {
      // A call still hung at the limit settles later on its own; its answer is dropped.
      const work = this.release(run, recordedEnd).catch((error: unknown): ReleaseTaskOutcome => {
        logFault("unit.fault", error, { jobId: run.job.jobId });
        return "lost";
      });
      const atLimit = this.sleep(this.deps.settings.durations.releaseTaskLimit, timer.signal).then(
        () => "limit" as const,
      );
      const outcome = await Promise.race([work, atLimit]);
      if (outcome === "limit") {
        // Stop writing and renewing: the lease runs out and a later check tries again (R-15).
        limit.abort();
        logReleaseFailed(taken.jobId, "SERVICE_UNAVAILABLE");
      }
      return outcome;
    } finally {
      timer.abort();
      lease.release();
    }
  }

  private async release(run: JobRun, recordedEnd: RecordedEnd): Promise<ReleaseTaskOutcome> {
    const { store, settings, intake, onQueued } = this.deps;
    const deps = { store, settings, intake, clock: this.clock, sleep: this.sleep };
    if (!(await releaseOriginals(run, deps, recordedEnd))) return "lost";
    if (recordedEnd === "read-done") {
      const now = run.now();
      const written = await run.write({
        ...RELEASED,
        steps: run.stepsWith("read", { state: "done", endedAt: now }),
      });
      if (!written) return "lost";
      const decided = await takeoverStep(store, run.job, decideTakeover, onQueued);
      if (!decided.ok) log("unit.failure", { code: decided.error.code, jobId: run.job.jobId });
      return decided.ok && decided.value ? "released" : "lost";
    }
    const end = endOfRecorded(recordedEnd, RELEASED);
    const written = await endJob(store, run.job, end, run.job.runPurpose, onQueued, "job");
    if (!written.ok) {
      log("unit.failure", { code: written.error.code, jobId: run.job.jobId });
      return "lost";
    }
    if (!written.value) return "lost";
    if (end.kind === "failed" && end.code === "INTERRUPTED") {
      raiseAlert("alert.case-processing.job-interrupted", {});
    }
    return "released";
  }
}
