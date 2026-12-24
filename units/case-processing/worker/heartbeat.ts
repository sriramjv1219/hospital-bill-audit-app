// The worker heartbeat (NFR18.3; observability-design section 3; Infrastructure Design review R-02;
// code-generation Step 37). Every 30 s (scaled) the worker upserts its row (opaque worker ID, release
// tag, start time, and `registeredAt` once every scheduled-job registration succeeded), then sends
// `case-processing.workers` with the count of rows beaten in the last 90 s, which the worker-missing
// alert reads. It keeps beating through the drain, and deletes its own row at exit. Once an hour it
// deletes rows stale for a day. The gauge carries no ID. The health check reads `lastBeatOkAt`.
import "@/units/case-processing/boundary";
import { systemClock, type Millis, type ProcessingClock } from "@/units/case-processing/boundary";
import {
  UNSCALED_DURATIONS_MS,
  type ProcessingSettings,
} from "@/contracts/server/config/processingConfig";
import { log } from "@/contracts/server/log/logger";
import type { WorkerRowsStore } from "@/units/case-processing/store/store";

/** Beats between two clean-ups of stale rows (once an hour at the 30 s beat). */
export const BEATS_PER_CLEANUP = 120;

/** What the heartbeat is built with. */
export interface HeartbeatDeps {
  readonly rows: WorkerRowsStore;
  readonly settings: ProcessingSettings;
  readonly workerId: string;
  readonly release: string;
  readonly clock?: ProcessingClock;
}

/** One worker's heartbeat. */
export class Heartbeat {
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly clock: ProcessingClock;
  private readonly startedAt: Millis;
  private registeredAt: Millis | undefined;
  private okAt: Millis | undefined;
  private beats = 0;
  private beating: Promise<void> | undefined;

  constructor(private readonly deps: HeartbeatDeps) {
    this.clock = deps.clock ?? systemClock;
    this.startedAt = this.clock.now();
  }

  /** When the last heartbeat write succeeded (the health check). */
  get lastBeatOkAt(): Millis | undefined {
    return this.okAt;
  }

  /** Records that every registration succeeded; the next beat writes `registeredAt`. */
  markRegistered(): void {
    this.registeredAt ??= this.clock.now();
  }

  /** Beats at once, then every 30 s (unref'd). */
  start(): Promise<void> {
    if (!this.timer) {
      this.timer = setInterval(() => void this.beat(), this.deps.settings.durations.heartbeat);
      (this.timer as { unref?: () => void }).unref?.();
    }
    return this.beat();
  }

  /** One beat: the row, then the live-worker gauge; one at a time. */
  beat(): Promise<void> {
    this.beating ??= this.beatOnce().finally(() => {
      this.beating = undefined;
    });
    return this.beating;
  }

  private async beatOnce(): Promise<void> {
    const { rows, settings } = this.deps;
    const written = await rows.beat({
      workerId: this.deps.workerId,
      release: this.deps.release,
      startedAt: this.startedAt,
      ...(this.registeredAt !== undefined ? { registeredAt: this.registeredAt } : {}),
    });
    if (!written.ok) {
      log("unit.failure", { code: written.error.code });
      return;
    }
    this.okAt = this.clock.now();
    const live = await rows.liveWorkers(settings.durations.liveWindow);
    if (live.ok) log("case-processing.workers", { count: live.value });
    else log("unit.failure", { code: live.error.code });
    this.beats += 1;
    if (this.beats % BEATS_PER_CLEANUP === 1) {
      const removed = await rows.removeStaleWorkers(UNSCALED_DURATIONS_MS.staleHeartbeatRow);
      if (!removed.ok) log("unit.failure", { code: removed.error.code });
    }
  }

  /** Stops beating and deletes this worker's row (the end of the drain). */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.beating;
    const removed = await this.deps.rows.removeWorker(this.deps.workerId);
    if (!removed.ok) log("unit.failure", { code: removed.error.code });
  }
}
