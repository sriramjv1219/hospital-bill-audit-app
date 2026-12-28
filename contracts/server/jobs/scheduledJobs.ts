import "server-only";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import {
  FIXED_DURATIONS_MS,
  scaleMs,
  scheduledIntervalMs,
} from "@/contracts/server/config/processingConfig";
import { fail, internal, okVoid } from "@/contracts/server/errors/result";
import { MAX_INTERVAL_SECONDS, MIN_INTERVAL_SECONDS } from "@/contracts/server/jobs/limits";
import type { ScheduledRunLock } from "@/contracts/server/jobs/runLock";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { LOG_STEPS, type LogStep } from "@/contracts/server/log/events";
import { log, logFault } from "@/contracts/server/log/logger";
import { ScheduledJobInput } from "@/contracts/server/schemas/operations";

export { MAX_INTERVAL_SECONDS, MIN_INTERVAL_SECONDS };

/**
 * Checks a job before it is registered: a ScheduledJob shape, a unique non-empty name,
 * and a whole-number interval from 60 to 86,400 seconds (BR6.1, CN-1).
 */
export function validateScheduledJob(
  job: unknown,
  registeredNames: ReadonlySet<string>,
): Result<void> {
  const parsed = ScheduledJobInput.safeParse(job);
  if (!parsed.success) return fail("VALIDATION_FAILED", "not a scheduled job");
  const { name, intervalSeconds } = parsed.data;
  if (name.trim().length === 0 || name.length > 64) {
    return fail("VALIDATION_FAILED", "job name is empty or too long");
  }
  if (
    !Number.isInteger(intervalSeconds) ||
    intervalSeconds < MIN_INTERVAL_SECONDS ||
    intervalSeconds > MAX_INTERVAL_SECONDS
  ) {
    return fail("VALIDATION_FAILED", "job interval is outside 60 to 86,400 seconds");
  }
  if (registeredNames.has(name)) return fail("VALIDATION_FAILED", "job name already registered");
  return okVoid();
}

/** What one run attempt did. */
export type RunOutcome =
  | { readonly status: "ran"; readonly processed: number }
  | { readonly status: "skipped" }
  | { readonly status: "failed"; readonly code: ErrorCode };

interface JobEntry {
  readonly job: ScheduledJob;
  running: boolean;
  lastStartedAt?: number;
  /** The stop signal of the run in progress, while one runs. */
  controller?: AbortController;
}

/** The timers the lock renewal uses; tests pass fake ones. */
export interface RunnerTimers {
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

const realTimers: RunnerTimers = {
  setInterval: (callback, ms) => {
    const handle = setInterval(callback, ms);
    // A renewal timer never keeps the process alive on its own.
    if (typeof handle === "object" && handle !== null && "unref" in handle) handle.unref();
    return handle;
  },
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

/**
 * What a runner is built with (case-processing TS-4; reliability-design section 6). Without a
 * `lock` the runner keeps its in-memory behaviour (unit tests and the in-app profiles). With one,
 * it takes, renews every 15 s (scaled) and finishes the lock around each run, and reads the last
 * start from the lock for the missed-run check, so it is right across restarts and with two
 * workers.
 */
export interface JobRunnerOptions {
  readonly lock?: ScheduledRunLock;
  /** The opaque worker instance ID written as the lock's holder; never a host name or address. */
  readonly holder?: string;
  /** The time scale from the processing settings; 1 unless the `test` profile sets 1/10. */
  readonly timeScale?: number;
  readonly timers?: RunnerTimers;
}

function stepOf(name: string): LogStep | undefined {
  return (LOG_STEPS as readonly string[]).includes(name) ? (name as LogStep) : undefined;
}

/**
 * Registers scheduled jobs and runs them one at a time per job (BR6.2): a run that is due
 * while the previous run of the same job is still going is skipped, and the next run
 * catches up because each job processes everything due (BR6.3). A failed run, and a run
 * that did not start on time, raise an alert (BR6.4). Which scheduler calls `runDue` is
 * chosen with hosting (OQ2); in the skeleton the dev and E2E job driver calls it
 * (contracts/standins/devJobDriver.ts).
 */
export class JobRunner {
  private readonly jobs = new Map<string, JobEntry>();
  private readonly lock?: ScheduledRunLock;
  private readonly holder: string;
  private readonly timeScale: number;
  private readonly timers: RunnerTimers;

  constructor(options: JobRunnerOptions = {}) {
    if (options.lock && !options.holder) throw new Error("a run lock needs a holder");
    this.lock = options.lock;
    this.holder = options.holder ?? "in-memory";
    this.timeScale = options.timeScale ?? 1;
    this.timers = options.timers ?? realTimers;
  }

  register(job: unknown): Result<void> {
    const valid = validateScheduledJob(job, new Set(this.jobs.keys()));
    if (!valid.ok) return valid;
    const scheduled = job as ScheduledJob;
    this.jobs.set(scheduled.name, { job: scheduled, running: false });
    return okVoid();
  }

  /** Names of the registered jobs. */
  names(): string[] {
    return [...this.jobs.keys()];
  }

  /**
   * The worker is stopping (its drain, case-processing NFR3.5): fires the stop signal of every run
   * in progress, so each starts no new work, finishes and records what is under way, and returns
   * (session-privacy NFR3.13; code-generation review-01 R-02). Runs keep their lock renewed until
   * they end. Starting new runs is the caller's to stop (the scheduler's driver).
   */
  stopRunning(): void {
    for (const entry of this.jobs.values()) {
      if (entry.controller && !entry.controller.signal.aborted) entry.controller.abort();
    }
  }

  /**
   * Runs the named job now, unless its previous run is still going. With a run lock the run happens
   * only if the lock is free (an interval of 0: a run asked for by hand is always due).
   */
  async runOnce(name: string, now: number = Date.now()): Promise<RunOutcome> {
    return this.runEntry(name, now, 0);
  }

  private async runEntry(name: string, now: number, intervalMs: number): Promise<RunOutcome> {
    const entry = this.jobs.get(name);
    if (!entry) return { status: "failed", code: "NOT_FOUND" };
    const step = stepOf(name);
    if (entry.running) {
      log("scheduled-job.skipped", { step });
      return { status: "skipped" };
    }
    entry.running = true;
    let token: number | null = null;
    if (this.lock) {
      try {
        token = await this.lock.take(name, intervalMs, this.holder);
      } catch (error) {
        entry.running = false;
        logFault("unit.fault", error, { step });
        return { status: "failed", code: "STORE_UNAVAILABLE" };
      }
      if (token === null) {
        // Not due yet, or another worker holds the run: nothing to log on every tick.
        entry.running = false;
        return { status: "skipped" };
      }
    }
    entry.lastStartedAt = now;
    const result = await this.runWithLock(entry, token, step);
    if (!result.ok) {
      raiseAlert("alert.scheduled-job-failed", { step, code: result.error.code });
      return { status: "failed", code: result.error.code };
    }
    log("scheduled-job.ran", { step, count: result.value.processed });
    return { status: "ran", processed: result.value.processed };
  }

  /**
   * One run: with a lock, renewed every 15 s (scaled) while the job runs; a renewal that fails logs
   * the lost lock and fires the job's stop signal. The lock is finished when the run ends.
   */
  private async runWithLock(
    entry: JobEntry,
    token: number | null,
    step: LogStep | undefined,
  ): Promise<Result<{ processed: number }>> {
    const controller = new AbortController();
    entry.controller = controller;
    const lock = this.lock;
    const name = entry.job.name;
    let renewal: unknown;
    if (lock && token !== null) {
      renewal = this.timers.setInterval(
        () => {
          void lock
            .renew(name, token)
            .catch(() => false)
            .then((kept) => {
              if (kept || controller.signal.aborted) return;
              log("scheduled-job.lock-lost", { step });
              controller.abort();
            });
        },
        scaleMs(FIXED_DURATIONS_MS.runLockRenew, this.timeScale),
      );
    }
    try {
      return await entry.job.run(controller.signal);
    } catch (error) {
      logFault("unit.fault", error, { step });
      return internal();
    } finally {
      entry.running = false;
      delete entry.controller;
      if (renewal !== undefined) this.timers.clearInterval(renewal);
      if (lock && token !== null) {
        await lock.finish(name, token).catch((error: unknown) => {
          logFault("unit.fault", error, { step });
        });
      }
    }
  }

  /**
   * Runs every job whose interval has passed since its last start. A job whose last start
   * is more than two intervals ago missed a run, which raises an alert (BR6.4).
   */
  async runDue(now: number = Date.now()): Promise<Record<string, RunOutcome>> {
    if (this.lock) return this.runDueLocked(now);
    const outcomes: Record<string, RunOutcome> = {};
    const due = [...this.jobs.values()].filter(
      (entry) =>
        entry.lastStartedAt === undefined ||
        now - entry.lastStartedAt >= entry.job.intervalSeconds * 1000,
    );
    for (const entry of due) {
      const intervalMs = entry.job.intervalSeconds * 1000;
      if (entry.lastStartedAt !== undefined && now - entry.lastStartedAt >= 2 * intervalMs) {
        raiseAlert("alert.scheduled-job-missed", { step: stepOf(entry.job.name) });
      }
    }
    await Promise.all(
      due.map(async (entry) => {
        outcomes[entry.job.name] = await this.runOnce(entry.job.name, now);
      }),
    );
    return outcomes;
  }

  /**
   * `runDue` with a run lock: each job not running here is offered to the lock, which decides
   * whether it is due (reliability-design section 6). The missed-run check reads the last start
   * from the lock, not from this process's memory (R-18).
   */
  private async runDueLocked(now: number): Promise<Record<string, RunOutcome>> {
    const lock = this.lock!;
    const outcomes: Record<string, RunOutcome> = {};
    const idle = [...this.jobs.values()].filter((entry) => !entry.running);
    await Promise.all(
      idle.map(async (entry) => {
        const interval = scheduledIntervalMs(entry.job.intervalSeconds, this.timeScale);
        if (!interval.ok) {
          outcomes[entry.job.name] = { status: "failed", code: interval.error.code };
          return;
        }
        try {
          const last = await lock.lastStartedAt(entry.job.name);
          if (last !== null && now - last.getTime() >= 2 * interval.value) {
            raiseAlert("alert.scheduled-job-missed", { step: stepOf(entry.job.name) });
          }
        } catch (error) {
          logFault("unit.fault", error, { step: stepOf(entry.job.name) });
        }
        outcomes[entry.job.name] = await this.runEntry(entry.job.name, now, interval.value);
      }),
    );
    return outcomes;
  }
}
