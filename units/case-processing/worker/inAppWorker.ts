// The worker inside the app process (BR7.1, BR7.3; NFR7.7; TS-3; infrastructure specification
// "Environments"; code-generation Step 26). In the `test`, `skeleton` and `reader-test` profiles a
// worker runs in the app process on the in-memory store, with the same claim order, executor and
// reader scheduler as the separate worker; in `launch` it is refused and only the separate worker
// runs jobs (NFR7.7). It is the worker core (worker/workerCore.ts: the claimer, the lease keeper,
// the lease check with its release tasks, the executor and the reader scheduler) on this process's
// store; the separate worker adds the scheduled-job scheduler, the heartbeat, the gauges and the
// drain (worker/processingWorker.ts). The in-app profiles drive scheduled jobs with the dev job
// driver over the unit's runner, as before (contracts/standins/devJobDriver.ts).
//
// It claims while a slot is free (`maxConcurrentJobs`), looks again every `claimLook` (5 s, scaled)
// on an unref'd timer so it never keeps a process alive, and at once when a job is queued
// (`wake`) or one of its own jobs ends. It holds no bill content: a claimed job is IDs and states.
import "@/units/case-processing/boundary";
import type { ProcessingClock, Sleep } from "@/units/case-processing/boundary";
import type { BuildProfile } from "@/contracts/server/config/runtimeConfig";
import type { ProcessingSettings } from "@/contracts/server/config/processingConfig";
import type { SessionId } from "@/contracts/types/ids";
import type { ProcessingUnits } from "@/units/case-processing/ports";
import type { ProcessingStore } from "@/units/case-processing/store/store";
import { WorkerCore } from "@/units/case-processing/worker/workerCore";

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
  private readonly core: WorkerCore;
  private stopped = false;
  private changeWaiters: (() => void)[] = [];

  constructor(private readonly deps: InAppWorkerDeps) {
    if (!inAppWorkerAllowed(deps.settings.profile)) {
      throw new InAppWorkerRefused(deps.settings.profile);
    }
    workersMade += 1;
    this.holder = deps.holder ?? `in-app-${workersMade}`;
    this.core = new WorkerCore({
      store: deps.store,
      settings: deps.settings,
      units: deps.units,
      holder: this.holder,
      ...(deps.clock ? { clock: deps.clock } : {}),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      onChange: () => this.changed(),
    });
  }

  /** Jobs this worker is running now. */
  get runningJobs(): number {
    return this.core.runningJobs;
  }

  /** The worker's parts (tests). */
  get parts(): WorkerCore {
    return this.core;
  }

  /** Starts the 5 s look and the lease check (unref'd) and looks once at once. */
  start(): void {
    if (this.stopped) return;
    this.core.start();
  }

  /** Looks for work now: called when a job is queued and when one of this worker's jobs ends. */
  wake(): void {
    if (this.stopped) return;
    this.core.wake();
  }

  /** Stops claiming; resolves once the jobs and release tasks it runs have ended. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.core.stop();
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
}
