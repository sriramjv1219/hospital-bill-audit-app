// The separate worker process, assembled (functional-spec.md W11; BR7.1 to BR7.3; NFR3.2, NFR3.5,
// NFR3.11, NFR7.7, NFR18.1, NFR18.3; logical-components section 1; code-generation Step 38). One
// long-running Node process: the worker core (claimer, two job slots, reader scheduler, lease keeper,
// lease check, release tasks), the scheduled-job scheduler with the run lock, the heartbeat, the
// gauges, the drain and, when asked, the health check. It runs in every profile on the PostgreSQL
// store; the in-app worker (worker/inAppWorker.ts) is the stand-in profiles' alternative and is
// refused in `launch`.
//
// Start-up, in order (W11): register every scheduled job (a failure stops the start with the
// registration alert); first heartbeat (with `registeredAt`); gauges; scheduled-job ticks; claiming.
// The worker writes no temporary file and records failures as codes only.
import "@/units/case-processing/boundary";
import type { Server } from "node:http";
import {
  realSleep,
  systemClock,
  type ProcessingClock,
  type Sleep,
} from "@/units/case-processing/boundary";
import type { ProcessingSettings } from "@/contracts/server/config/processingConfig";
import type { Result } from "@/contracts/types/errors";
import type { ScheduledRunLock } from "@/contracts/server/jobs/runLock";
import { ok } from "@/contracts/server/errors/result";
import type { JobId } from "@/contracts/types/ids";
import type { ReleaseTaskOutcome } from "@/units/case-processing/release/releaseTask";
import type { ProcessingStore, WorkerRowsStore } from "@/units/case-processing/store/store";
import { DrainController, type DrainOutcome } from "@/units/case-processing/worker/drain";
import { Gauges } from "@/units/case-processing/worker/gauges";
import { startHealthCheck } from "@/units/case-processing/worker/healthCheck";
import { Heartbeat } from "@/units/case-processing/worker/heartbeat";
import {
  compositionComplete,
  registerScheduledJobs,
  type RunLockRows,
  type WorkerComposition,
} from "@/units/case-processing/worker/registrations";
import { ScheduledJobScheduler } from "@/units/case-processing/worker/scheduledJobScheduler";
import { WorkerCore } from "@/units/case-processing/worker/workerCore";

/** What the worker process is built with. */
export interface ProcessingWorkerDeps {
  readonly store: ProcessingStore;
  readonly rows: WorkerRowsStore;
  readonly lock: ScheduledRunLock & Partial<RunLockRows>;
  readonly settings: ProcessingSettings;
  readonly composition: WorkerComposition;
  /** An opaque worker instance ID (heartbeat row, lease and lock holder). */
  readonly workerId: string;
  /** The release tag written to the heartbeat row. */
  readonly release: string;
  readonly healthPort?: number;
  readonly clock?: ProcessingClock;
  readonly sleep?: Sleep;
  /** Told when a release task ends (tests). */
  readonly onReleaseDone?: (jobId: JobId, outcome: ReleaseTaskOutcome) => void;
}

/** The worker process's parts. */
export class ProcessingWorker {
  readonly core: WorkerCore;
  readonly scheduler: ScheduledJobScheduler;
  readonly heartbeat: Heartbeat;
  readonly gauges: Gauges;
  readonly drainer: DrainController;
  private health: Server | undefined;
  private finished = false;

  constructor(private readonly deps: ProcessingWorkerDeps) {
    const clock = deps.clock ?? systemClock;
    const sleep = deps.sleep ?? realSleep;
    this.core = new WorkerCore({
      store: deps.store,
      settings: deps.settings,
      units: deps.composition.units,
      holder: deps.workerId,
      clock,
      sleep,
      ...(deps.onReleaseDone ? { onReleaseDone: deps.onReleaseDone } : {}),
    });
    this.scheduler = new ScheduledJobScheduler({
      settings: deps.settings,
      lock: deps.lock,
      holder: deps.workerId,
      clock,
    });
    this.heartbeat = new Heartbeat({
      rows: deps.rows,
      settings: deps.settings,
      workerId: deps.workerId,
      release: deps.release,
      clock,
    });
    this.gauges = new Gauges({
      store: deps.store,
      settings: deps.settings,
      holder: deps.workerId,
      clock,
    });
    this.drainer = new DrainController({
      drainMs: deps.settings.drainMs,
      sleep,
      parts: {
        stopClaiming: () => this.core.stopClaiming(),
        stopStartingRuns: () => this.scheduler.stopStarting(),
        workIdle: async () => {
          await this.core.idle();
          await this.scheduler.idle(Number.MAX_SAFE_INTEGER, (ms) => sleep(ms));
        },
        finish: () => this.finish(),
      },
    });
  }

  /** Registers the scheduled jobs and starts every part; a failed registration starts nothing. */
  async start(): Promise<Result<readonly string[]>> {
    const complete = compositionComplete(this.deps.composition);
    if (!complete.ok) return complete;
    const lockRows = this.deps.lock.ensureRows
      ? { ensureRows: this.deps.lock.ensureRows.bind(this.deps.lock) }
      : undefined;
    const names = await registerScheduledJobs(
      this.scheduler.runner,
      this.deps.composition,
      lockRows,
    );
    if (!names.ok) return names;
    this.heartbeat.markRegistered();
    await this.heartbeat.start();
    if (this.deps.healthPort !== undefined) {
      this.health = await startHealthCheck(this.deps.healthPort, {
        lastBeatOkAt: () => this.heartbeat.lastBeatOkAt,
        windowMs: this.deps.settings.durations.liveWindow,
        ...(this.deps.clock ? { clock: this.deps.clock } : {}),
      });
    }
    await this.gauges.start();
    this.scheduler.start();
    this.core.start();
    return ok(names.value);
  }

  /** The drain (the stop signal): resolves once the worker has stopped. */
  drain(): Promise<DrainOutcome> {
    return this.drainer.drain();
  }

  /** Stops every timer, deletes the heartbeat row and closes what the composition opened. */
  private async finish(): Promise<void> {
    if (this.finished) return;
    this.finished = true;
    this.core.halt();
    this.scheduler.stopStarting();
    this.gauges.stop();
    await this.heartbeat.stop();
    await new Promise<void>((resolve) =>
      this.health ? this.health.close(() => resolve()) : resolve(),
    );
    await this.deps.composition.close?.();
  }
}
