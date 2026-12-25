// The worker core (logical-components section 1; reliability-design sections 3 and 4;
// code-generation Steps 26, 33 and 36): the parts every worker runs, in the app process (the in-app
// worker of the `test`, `skeleton` and `reader-test` profiles) and in the separate worker process.
//   - the Claimer, which claims into `maxConcurrentJobs` slots and starts the lease check first;
//   - the JobExecutor with the worker's ReaderScheduler (six readers shared by its slots);
//   - the LeaseKeeper, renewing the lease of every job the worker runs or releases;
//   - the LeaseChecker with its two ReleaseTasks.
// The separate worker adds the scheduled-job scheduler, the heartbeat, the gauges and the drain
// (worker/processingWorker.ts). Nothing here holds bill content beyond one running job's memory.
import "@/units/case-processing/boundary";
import {
  realSleep,
  systemClock,
  type ProcessingClock,
  type Sleep,
} from "@/units/case-processing/boundary";
import type { ProcessingSettings } from "@/contracts/server/config/processingConfig";
import type { JobId } from "@/contracts/types/ids";
import { log } from "@/contracts/server/log/logger";
import { JobExecutor } from "@/units/case-processing/executor/jobExecutor";
import type { ProcessingJobRecord } from "@/units/case-processing/model/records";
import type { ProcessingUnits } from "@/units/case-processing/ports";
import { ReaderScheduler } from "@/units/case-processing/reading/readerScheduler";
import { ReleaseTasks, type ReleaseTaskOutcome } from "@/units/case-processing/release/releaseTask";
import type { ProcessingStore } from "@/units/case-processing/store/store";
import { Claimer } from "@/units/case-processing/worker/claimer";
import { LeaseChecker } from "@/units/case-processing/worker/leaseChecker";
import { LeaseKeeper, type LeaseLoss } from "@/units/case-processing/worker/leaseKeeper";

/** What the worker core is built with. */
export interface WorkerCoreDeps {
  readonly store: ProcessingStore;
  readonly settings: ProcessingSettings;
  readonly units: ProcessingUnits;
  /** An opaque worker instance ID: never a host name or an address. */
  readonly holder: string;
  readonly clock?: ProcessingClock;
  readonly sleep?: Sleep;
  /** Told whenever the set of running jobs changes. */
  readonly onChange?: () => void;
  /** Told when a release task ends (tests). */
  readonly onReleaseDone?: (jobId: JobId, outcome: ReleaseTaskOutcome) => void;
}

/** The claimer, executor, reader scheduler, lease keeper, lease check and release tasks. */
export class WorkerCore {
  readonly holder: string;
  readonly keeper: LeaseKeeper;
  readonly tasks: ReleaseTasks;
  readonly checker: LeaseChecker;
  readonly claimer: Claimer;
  readonly executor: JobExecutor;
  readonly scheduler: ReaderScheduler;

  constructor(deps: WorkerCoreDeps) {
    const clock = deps.clock ?? systemClock;
    const sleep = deps.sleep ?? realSleep;
    this.holder = deps.holder;
    const onQueued = () => this.wake();
    this.keeper = new LeaseKeeper({
      store: deps.store,
      settings: deps.settings,
      clock,
      onLoss: (jobId, loss: LeaseLoss) =>
        log("unit.failure", { code: loss === "lost" ? "CANCELLED" : "STORE_UNAVAILABLE", jobId }),
    });
    this.tasks = new ReleaseTasks({
      store: deps.store,
      settings: deps.settings,
      intake: deps.units.intake,
      keeper: this.keeper,
      clock,
      sleep,
      onQueued,
      ...(deps.onReleaseDone ? { onDone: deps.onReleaseDone } : {}),
    });
    this.checker = new LeaseChecker({
      store: deps.store,
      settings: deps.settings,
      holder: deps.holder,
      tasks: this.tasks,
      clock,
      onQueued,
    });
    this.scheduler = new ReaderScheduler({ clock });
    this.executor = new JobExecutor({
      store: deps.store,
      clock,
      sleep,
      settings: deps.settings,
      units: deps.units,
      scheduler: this.scheduler,
      onQueued,
    });
    this.claimer = new Claimer({
      store: deps.store,
      settings: deps.settings,
      holder: deps.holder,
      clock,
      run: (job) => this.runJob(job),
      beforeClaim: () => this.checker.runIfIdle(),
      ...(deps.onChange ? { onChange: deps.onChange } : {}),
    });
  }

  /** Jobs this worker is running now. */
  get runningJobs(): number {
    return this.claimer.runningJobs;
  }

  /** Starts the claim look and the lease check, and looks for work at once. */
  start(): void {
    this.checker.start();
    this.claimer.start();
  }

  /** Looks for work now. */
  wake(): void {
    this.claimer.wake();
  }

  /** Stops claiming; leases, release tasks and the lease check go on (the drain). */
  stopClaiming(): void {
    this.claimer.stopClaiming();
  }

  /** Resolves once every running job and release task has ended. */
  async idle(): Promise<void> {
    await Promise.all([this.claimer.idle(), this.tasks.idle()]);
  }

  /** Stops claiming and the lease check, waits for running work, then stops renewing. */
  async stop(): Promise<void> {
    this.stopClaiming();
    this.checker.stop();
    await this.idle();
    this.keeper.stop();
  }

  /** Stops everything at once, without waiting (the end of a drain): leases run out. */
  halt(): void {
    this.stopClaiming();
    this.checker.stop();
    this.keeper.stop();
  }

  /** Runs one claimed job with its lease renewed; the keeper's loss stops it without writing. */
  private async runJob(job: ProcessingJobRecord): Promise<void> {
    const lease = this.keeper.track(job.jobId, job.leaseToken);
    try {
      await this.executor.run(job, lease.signal);
    } finally {
      lease.release();
    }
  }
}
