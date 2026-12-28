// The scheduled-job scheduler (functional-spec.md W11 step 2; BR7.1; NFR3.5, NFR3.11, NFR14.3;
// reliability-design sections 5 and 6; logical-components "ScheduledJobScheduler"; code-generation
// Step 37). Every 60 s (scaled) the contracts' non-awaiting job driver (CN-49) calls `runDue` on a
// `JobRunner` built with the run lock: each registered job not running here is offered to the lock,
// which runs it once per interval and on one worker at a time. The driver never waits for an earlier
// tick, so a slow hourly job never holds back the one-minute jobs, and runs never wait for
// processing jobs or the other way round (scheduled runs and the claimer share nothing).
//
// On the drain it stops starting runs and fires the stop signal of every run in progress, so each
// starts no new work and returns (session-privacy NFR3.13; its code-generation review-01 R-02);
// runs in progress keep renewing their locks (the runner's own 15 s timer) until they end.
import "@/units/case-processing/boundary";
import { systemClock, type ProcessingClock } from "@/units/case-processing/boundary";
import type { ProcessingSettings } from "@/contracts/server/config/processingConfig";
import {
  startJobDriver,
  type DriverTimers,
  type JobDriver,
} from "@/contracts/server/jobs/jobDriver";
import type { ScheduledRunLock } from "@/contracts/server/jobs/runLock";
import { JobRunner } from "@/contracts/server/jobs/scheduledJobs";

/** What the scheduler is built with. */
export interface ScheduledJobSchedulerDeps {
  readonly settings: ProcessingSettings;
  readonly lock: ScheduledRunLock;
  /** The worker's holder name, written as the lock's holder. */
  readonly holder: string;
  readonly clock?: ProcessingClock;
  readonly timers?: DriverTimers;
}

const unrefTimers: DriverTimers = {
  setInterval: (callback, ms) => {
    const handle = setInterval(callback, ms);
    (handle as { unref?: () => void }).unref?.();
    return handle;
  },
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

/** The worker's scheduled jobs. */
export class ScheduledJobScheduler {
  /** The registry the worker registers every unit's scheduled jobs on (W11 step 1). */
  readonly runner: JobRunner;
  private driver: JobDriver | undefined;
  private readonly clock: ProcessingClock;

  constructor(private readonly deps: ScheduledJobSchedulerDeps) {
    this.clock = deps.clock ?? systemClock;
    this.runner = new JobRunner({
      lock: deps.lock,
      holder: deps.holder,
      timeScale: deps.settings.timeScale,
    });
  }

  /** True while ticks are started. */
  get started(): boolean {
    return this.driver !== undefined;
  }

  /** `runDue` calls started and not yet finished: a run in progress keeps its call open. */
  get inFlight(): number {
    return (this.driver ?? this.stoppedDriver)?.inFlight ?? 0;
  }

  private stoppedDriver: JobDriver | undefined;

  /** Starts the 60 s ticks and ticks once at once. */
  start(): void {
    if (this.driver) return;
    this.driver = startJobDriver(this.runner, {
      intervalMs: this.deps.settings.durations.schedulerTick,
      clock: this.clock,
      timers: this.deps.timers ?? unrefTimers,
    });
    this.driver.tick();
  }

  /**
   * Stops starting runs (the drain) and tells the runs in progress to start no new work; they
   * finish what is under way and keep their locks renewed until they end.
   */
  stopStarting(): void {
    this.runner.stopRunning();
    if (!this.driver) return;
    this.driver.stop();
    this.stoppedDriver = this.driver;
    this.driver = undefined;
  }

  /** Resolves once no `runDue` call is in flight, or after `limitMs`; true when none is left. */
  async idle(limitMs: number, poll: (ms: number) => Promise<void>): Promise<boolean> {
    const deadline = this.clock.now() + limitMs;
    for (;;) {
      if (this.inFlight === 0) return true;
      if (this.clock.now() >= deadline) return false;
      await poll(Math.min(250, Math.max(1, deadline - this.clock.now())));
    }
  }
}
