// The lease keeper (BR5.1; NFR3.3; reliability-design section 3; logical-components "LeaseKeeper";
// code-generation Step 33). It renews the lease of every job its worker holds, a running job or one
// a release task works on, every 15 s (scaled), so a 45 s lease survives one missed or slow renewal.
//
// - A renewal that changes no row means the lease is gone (taken over, or the session deleted): the
//   job's stop signal fires at once and the job stops without writing (BR5.3).
// - When no renewal has succeeded for 40 s (the store cannot be reached), the signal fires too,
//   because the worker can no longer tell whether it holds the lease. 40 s is before the lease's
//   45 s, so a job never runs on after another worker could have taken it over.
// - One renewal at a time per job: a renewal still in its store tries skips that job's next tick.
// Timers are unref'd, so the keeper never keeps a process alive on its own.
import "@/units/case-processing/boundary";
import { systemClock, type Millis, type ProcessingClock } from "@/units/case-processing/boundary";
import type { ProcessingSettings } from "@/contracts/server/config/processingConfig";
import type { JobId } from "@/contracts/types/ids";
import { log } from "@/contracts/server/log/logger";
import type { ProcessingStore } from "@/units/case-processing/store/store";

/** Why the keeper stopped a job. */
export type LeaseLoss = "lost" | "no-renewal";

/** A job the keeper renews. */
export interface KeptLease {
  /** Fires when the lease is lost or no renewal succeeded for 40 s. */
  readonly signal: AbortSignal;
  /** Stops renewing (the job ended, or a release task gave up). */
  release(): void;
}

interface Entry {
  readonly jobId: JobId;
  readonly token: number;
  readonly controller: AbortController;
  lastRenewedAt: Millis;
  renewing: boolean;
  selfStop: ReturnType<typeof setTimeout> | undefined;
}

/** What the keeper is built with. */
export interface LeaseKeeperDeps {
  readonly store: Pick<ProcessingStore, "renewLease">;
  readonly settings: ProcessingSettings;
  readonly clock?: ProcessingClock;
  /** Told when the keeper stops a job (tests and the worker's log). */
  readonly onLoss?: (jobId: JobId, loss: LeaseLoss) => void;
}

function unref(handle: unknown): void {
  (handle as { unref?: () => void } | undefined)?.unref?.();
}

/** Renews the leases of one worker's jobs. */
export class LeaseKeeper {
  private readonly entries = new Map<JobId, Entry>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly clock: ProcessingClock;

  constructor(private readonly deps: LeaseKeeperDeps) {
    this.clock = deps.clock ?? systemClock;
  }

  /** Jobs whose lease is renewed now. */
  get size(): number {
    return this.entries.size;
  }

  /** Starts renewing a lease just taken (a claim or a takeover) with `token`. */
  track(jobId: JobId, token: number): KeptLease {
    this.entries.get(jobId)?.controller.abort();
    const entry: Entry = {
      jobId,
      token,
      controller: new AbortController(),
      lastRenewedAt: this.clock.now(),
      renewing: false,
      selfStop: undefined,
    };
    this.entries.set(jobId, entry);
    this.armSelfStop(entry);
    this.ensureTimer();
    return {
      signal: entry.controller.signal,
      release: () => this.untrack(entry),
    };
  }

  /** Renews every lease now (the timer's tick; tests call it directly). */
  async renewAll(): Promise<void> {
    await Promise.all([...this.entries.values()].map((entry) => this.renew(entry)));
  }

  /** Stops every renewal (the worker exits); the jobs' signals do not fire. */
  stop(): void {
    for (const entry of this.entries.values()) clearTimeout(entry.selfStop);
    this.entries.clear();
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private ensureTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.renewAll(), this.deps.settings.durations.leaseRenew);
    unref(this.timer);
  }

  private armSelfStop(entry: Entry): void {
    clearTimeout(entry.selfStop);
    entry.selfStop = setTimeout(() => this.lose(entry, "no-renewal"), this.selfStopMs());
    unref(entry.selfStop);
  }

  private selfStopMs(): number {
    return this.deps.settings.durations.selfStop;
  }

  private async renew(entry: Entry): Promise<void> {
    if (entry.renewing || this.entries.get(entry.jobId) !== entry) return;
    entry.renewing = true;
    try {
      const renewed = await this.deps.store.renewLease(
        entry.jobId,
        entry.token,
        this.deps.settings.durations.lease,
      );
      if (this.entries.get(entry.jobId) !== entry) return;
      if (renewed.ok && renewed.value) {
        entry.lastRenewedAt = this.clock.now();
        this.armSelfStop(entry);
        return;
      }
      if (renewed.ok) return this.lose(entry, "lost");
      log("unit.failure", { code: renewed.error.code });
      // A failed renewal is tolerated until 40 s without one (the self-stop timer).
      if (this.clock.now() - entry.lastRenewedAt >= this.selfStopMs()) {
        this.lose(entry, "no-renewal");
      }
    } finally {
      entry.renewing = false;
    }
  }

  private lose(entry: Entry, loss: LeaseLoss): void {
    if (this.entries.get(entry.jobId) !== entry) return;
    this.untrack(entry);
    entry.controller.abort();
    this.deps.onLoss?.(entry.jobId, loss);
  }

  private untrack(entry: Entry): void {
    clearTimeout(entry.selfStop);
    if (this.entries.get(entry.jobId) === entry) this.entries.delete(entry.jobId);
    if (this.entries.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
