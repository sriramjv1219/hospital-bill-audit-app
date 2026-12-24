// The worker inside the app process (BR7.1, BR7.3; NFR7.7; TS-3; infrastructure specification
// "Environments"; code-generation Step 26). In the `test`, `skeleton` and `reader-test` profiles a
// worker runs in the app process on the in-memory store, with the same claim order, executor and
// reader scheduler as the separate worker; in `launch` it is refused and only the separate worker
// runs jobs (NFR7.7). Group 3 adds the lease keeper, the lease check and the PostgreSQL parts; until
// then nothing renews a lease here, which is safe because nothing in this process takes one over.
//
// It claims while a slot is free (`maxConcurrentJobs`), looks again every `claimLook` (5 s, scaled)
// on an unref'd timer so it never keeps a process alive, and at once when a job is queued
// (`wake`) or one of its own jobs ends. It holds no bill content: a claimed job is IDs and states.
import "@/units/case-processing/boundary";
import {
  realSleep,
  systemClock,
  type ProcessingClock,
  type Sleep,
} from "@/units/case-processing/boundary";
import type { BuildProfile } from "@/contracts/server/config/runtimeConfig";
import type { ProcessingSettings } from "@/contracts/server/config/processingConfig";
import type { SessionId } from "@/contracts/types/ids";
import { log, logFault } from "@/contracts/server/log/logger";
import { JobExecutor } from "@/units/case-processing/executor/jobExecutor";
import type { ProcessingUnits } from "@/units/case-processing/ports";
import { ReaderScheduler } from "@/units/case-processing/reading/readerScheduler";
import type { ProcessingStore } from "@/units/case-processing/store/store";
import { logClaimed } from "@/units/case-processing/telemetry/events";

/** The profiles the in-app worker may run in (NFR7.7). */
export const IN_APP_WORKER_PROFILES: readonly BuildProfile[] = ["test", "skeleton", "reader-test"];

/** True when `profile` may run jobs in the app process. */
export function inAppWorkerAllowed(profile: BuildProfile): boolean {
  return IN_APP_WORKER_PROFILES.includes(profile);
}

/** Thrown when the in-app worker is asked for in a profile that refuses it (NFR7.7). */
export class InAppWorkerRefused extends Error {
  constructor(profile: BuildProfile) {
    super(`the in-app worker is refused in the ${profile} profile (NFR7.7)`);
    this.name = "InAppWorkerRefused";
  }
}

let workersMade = 0;

/** What the in-app worker is built with. */
export interface InAppWorkerDeps {
  readonly store: ProcessingStore;
  readonly settings: ProcessingSettings;
  readonly units: ProcessingUnits;
  readonly clock?: ProcessingClock;
  readonly sleep?: Sleep;
  /** The holder name written on claimed jobs; a fresh one per worker by default. */
  readonly holder?: string;
}

/** The worker in the app process. */
export class InAppWorker {
  readonly holder: string;
  private readonly executor: JobExecutor;
  private readonly runs = new Map<SessionId, Promise<void>>();
  private running = 0;
  private pumping = false;
  private again = false;
  private stopped = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private changeWaiters: (() => void)[] = [];

  constructor(private readonly deps: InAppWorkerDeps) {
    if (!inAppWorkerAllowed(deps.settings.profile)) {
      throw new InAppWorkerRefused(deps.settings.profile);
    }
    const clock = deps.clock ?? systemClock;
    workersMade += 1;
    this.holder = deps.holder ?? `in-app-${workersMade}`;
    this.executor = new JobExecutor({
      store: deps.store,
      clock,
      sleep: deps.sleep ?? realSleep,
      settings: deps.settings,
      units: deps.units,
      scheduler: new ReaderScheduler({ clock }),
      onQueued: () => this.wake(),
    });
  }

  /** Jobs this worker is running now. */
  get runningJobs(): number {
    return this.running;
  }

  /** Starts the 5 s look (unref'd) and looks once at once. */
  start(): void {
    if (this.stopped || this.timer) return;
    this.timer = setInterval(() => this.wake(), this.deps.settings.durations.claimLook);
    (this.timer as { unref?: () => void }).unref?.();
    this.wake();
  }

  /** Looks for work now: called when a job is queued and when one of this worker's jobs ends. */
  wake(): void {
    if (this.stopped) return;
    if (this.pumping) {
      this.again = true;
      return;
    }
    void this.pump();
  }

  /** Stops claiming; resolves once the jobs it runs have ended. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await Promise.all([...this.runs.values()]);
    this.changed();
  }

  /**
   * Resolves once the session has no job queued or running (tests and the skeleton's helpers). A
   * job left queued because the worker stopped is not waited for.
   */
  async settled(sessionId: SessionId): Promise<void> {
    for (;;) {
      // Taken before the read, so a change between the read and the wait is not missed.
      const next = this.nextChange();
      const view = await this.deps.store.readSession(sessionId);
      if (!view.ok) return;
      const active = view.value.jobs.some((j) => j.state === "queued" || j.state === "running");
      if (!active || this.stopped) return;
      this.wake();
      await next;
    }
  }

  private nextChange(): Promise<void> {
    return new Promise((resolve) => this.changeWaiters.push(resolve));
  }

  private changed(): void {
    const waiters = this.changeWaiters;
    this.changeWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private async pump(): Promise<void> {
    this.pumping = true;
    try {
      do {
        this.again = false;
        while (!this.stopped && this.running < this.deps.settings.maxConcurrentJobs) {
          const claimed = await this.deps.store.claimNext(
            this.holder,
            this.deps.settings.durations.lease,
          );
          if (!claimed.ok) {
            log("unit.failure", { code: claimed.error.code });
            break;
          }
          if (!claimed.value) break;
          const job = claimed.value;
          logClaimed(job, (this.deps.clock ?? systemClock).now());
          this.running += 1;
          const run = this.executor
            .run(job)
            .catch((error: unknown) => logFault("unit.fault", error, { jobId: job.jobId }))
            .finally(() => {
              this.running -= 1;
              if (this.runs.get(job.sessionId) === run) this.runs.delete(job.sessionId);
              this.changed();
              this.wake();
            });
          this.runs.set(job.sessionId, run);
          this.changed();
        }
      } while (this.again && !this.stopped);
    } finally {
      this.pumping = false;
    }
  }
}
