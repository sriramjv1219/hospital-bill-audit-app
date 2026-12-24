// The claimer (BR2.4, BR2.5, BR5.1; NFR1.2, NFR1.3, NFR3.3, NFR14.2, NFR14.3; reliability-design
// section 3; logical-components "Claimer"; code-generation Step 33). It claims the oldest queued job
// (by `queuedAt`, ties by `jobId`) only while one of its worker's `maxConcurrentJobs` slots is free.
// It looks every 5 s (scaled), when a job is queued in its own process (`wake`) and at once when one
// of its own jobs ends. Before it claims it starts the lease check if none is running, so lost jobs
// are found by whichever worker looks for work (W10), without waiting for that check to end.
//
// The claim is one store step (`FOR UPDATE SKIP LOCKED` on PostgreSQL): two workers never take one
// job. A claimed job is IDs and states only; the worker's `run` callback runs it.
import "@/units/case-processing/boundary";
import { systemClock, type ProcessingClock } from "@/units/case-processing/boundary";
import type { ProcessingSettings } from "@/contracts/server/config/processingConfig";
import type { SessionId } from "@/contracts/types/ids";
import { log, logFault } from "@/contracts/server/log/logger";
import type { ProcessingJobRecord } from "@/units/case-processing/model/records";
import type { ProcessingStore } from "@/units/case-processing/store/store";
import { logClaimed } from "@/units/case-processing/telemetry/events";

/** What the claimer is built with. */
export interface ClaimerDeps {
  readonly store: Pick<ProcessingStore, "claimNext">;
  readonly settings: ProcessingSettings;
  /** The holder name written on claimed jobs: an opaque worker instance ID. */
  readonly holder: string;
  /** Runs one claimed job to its end; never rejects (the executor's own guarantee). */
  readonly run: (job: ProcessingJobRecord) => Promise<void>;
  /** Started before each claim when no lease check is running; never awaited (W10). */
  readonly beforeClaim?: () => void;
  readonly clock?: ProcessingClock;
  /** Told whenever the set of running jobs changes (the in-app worker's `settled`). */
  readonly onChange?: () => void;
}

function unref(handle: unknown): void {
  (handle as { unref?: () => void } | undefined)?.unref?.();
}

/** Claims queued jobs into a worker's free slots. */
export class Claimer {
  private readonly runs = new Map<SessionId, Promise<void>>();
  private running = 0;
  private pumping = false;
  private again = false;
  private claiming = true;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly clock: ProcessingClock;

  constructor(private readonly deps: ClaimerDeps) {
    this.clock = deps.clock ?? systemClock;
  }

  /** Jobs this worker is running now. */
  get runningJobs(): number {
    return this.running;
  }

  /** False once claiming stopped (a drain or a stop). */
  get isClaiming(): boolean {
    return this.claiming;
  }

  /** Starts the 5 s look (unref'd) and looks once at once. */
  start(): void {
    if (!this.claiming || this.timer) return;
    this.timer = setInterval(() => this.wake(), this.deps.settings.durations.claimLook);
    unref(this.timer);
    this.wake();
  }

  /** Looks for work now. */
  wake(): void {
    if (!this.claiming) return;
    if (this.pumping) {
      this.again = true;
      return;
    }
    void this.pump();
  }

  /** Stops claiming; jobs already running go on (the drain, reliability-design section 5). */
  stopClaiming(): void {
    this.claiming = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Resolves once every job this worker runs has ended. */
  async idle(): Promise<void> {
    while (this.runs.size > 0) await Promise.all([...this.runs.values()]);
  }

  private async pump(): Promise<void> {
    this.pumping = true;
    try {
      do {
        this.again = false;
        if (this.claiming && this.running < this.deps.settings.maxConcurrentJobs) {
          this.deps.beforeClaim?.();
        }
        while (this.claiming && this.running < this.deps.settings.maxConcurrentJobs) {
          const claimed = await this.deps.store.claimNext(
            this.deps.holder,
            this.deps.settings.durations.lease,
          );
          if (!claimed.ok) {
            log("unit.failure", { code: claimed.error.code });
            break;
          }
          if (!claimed.value) break;
          // A job claimed just as claiming stopped is still run: it holds this worker's lease.
          this.launch(claimed.value);
        }
      } while (this.again && this.claiming);
    } finally {
      this.pumping = false;
    }
  }

  private launch(job: ProcessingJobRecord): void {
    logClaimed(job, this.clock.now());
    this.running += 1;
    const run = Promise.resolve()
      .then(() => this.deps.run(job))
      .catch((error: unknown) => logFault("unit.fault", error, { jobId: job.jobId }))
      .finally(() => {
        this.running -= 1;
        if (this.runs.get(job.sessionId) === run) this.runs.delete(job.sessionId);
        this.deps.onChange?.();
        // A slot is free: the next claim is immediate (BR2.5).
        this.wake();
      });
    this.runs.set(job.sessionId, run);
    this.deps.onChange?.();
  }
}
