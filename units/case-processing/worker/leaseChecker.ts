// The lease check (functional-spec.md W10; BR2.3, BR5.2, BR5.3; NFR3.3, NFR3.4, NFR3.8, NFR8.3;
// reliability-design sections 3, 4 and 8; security-design sections 4 and 5; Infrastructure Design
// R-14, R-15; code-generation Q2 for review-02 R-13; code-generation Step 36).
//
// Every 30 s (scaled) and before each claim, one check at a time per worker: a check that is due
// while the last one runs is skipped. A check:
//   1. reads the running jobs whose lease ran out, oldest expiry first;
//   2. chooses each one's route (worker/recovery.ts) and, unless the route is `leave`, takes the job
//      over in one statement that checks the lease is still out, raises the token and gives this
//      worker a fresh 45 s lease (security-design section 4);
//   3. cancels it, hands it to a release task, applies the cut-off, or resumes it or ends it
//      INTERRUPTED in one fenced session step;
//   4. queues any held job of a session with nothing queued or running in front (W10 step 5).
// The check never waits for document-intake: release work is a release task's (R-15). It writes as
// `cp_operations`; a release task writes the job as `cp_job` with the takeover's token.
import "@/units/case-processing/boundary";
import { systemClock, type ProcessingClock } from "@/units/case-processing/boundary";
import type { ProcessingSettings } from "@/contracts/server/config/processingConfig";
import { log, logFault } from "@/contracts/server/log/logger";
import type { ProcessingJobRecord } from "@/units/case-processing/model/records";
import type { ReleaseTasks } from "@/units/case-processing/release/releaseTask";
import type { ProcessingStore } from "@/units/case-processing/store/store";
import { logReleaseFailed } from "@/units/case-processing/telemetry/events";
import {
  decideCutOff,
  decideTakeover,
  recordedEndOf,
  recoverSession,
  routeOf,
  takeoverStep,
  type TakeoverRoute,
} from "@/units/case-processing/worker/recovery";

/** The most expired jobs and stranded sessions one check handles; the next check takes the rest. */
export const LEASE_CHECK_BATCH = 20;

/** What one check did, for the tests and the logs. */
export interface LeaseCheckSummary {
  readonly expired: number;
  readonly routes: Readonly<Partial<Record<TakeoverRoute, number>>>;
  readonly recovered: number;
}

/** What the lease check is built with. */
export interface LeaseCheckerDeps {
  readonly store: ProcessingStore;
  readonly settings: ProcessingSettings;
  /** This worker's holder name, written on jobs it takes over. */
  readonly holder: string;
  readonly tasks: Pick<ReleaseTasks, "free" | "hasTried" | "isRunning" | "start">;
  readonly clock?: ProcessingClock;
  /** Told when the check queued a job (a resume, a held follow-up, a recovery). */
  readonly onQueued?: () => void;
}

function unref(handle: unknown): void {
  (handle as { unref?: () => void } | undefined)?.unref?.();
}

const EMPTY: LeaseCheckSummary = { expired: 0, routes: {}, recovered: 0 };

/** One worker's lease check. */
export class LeaseChecker {
  private current: Promise<LeaseCheckSummary> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly clock: ProcessingClock;

  constructor(private readonly deps: LeaseCheckerDeps) {
    this.clock = deps.clock ?? systemClock;
  }

  /** True while a check runs. */
  get checking(): boolean {
    return this.current !== undefined;
  }

  /** Starts the 30 s check (unref'd). */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.runIfIdle(), this.deps.settings.durations.leaseCheck);
    unref(this.timer);
  }

  /** Stops the timer; a check in progress finishes. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Starts a check unless one runs (the claimer calls this before it claims). */
  runIfIdle(): void {
    if (this.current) return;
    void this.check();
  }

  /** Runs one check, or answers the one running: never two at once per worker. */
  check(): Promise<LeaseCheckSummary> {
    if (this.current) return this.current;
    const running = this.checkOnce()
      .catch((error: unknown) => {
        logFault("unit.fault", error);
        return EMPTY;
      })
      .finally(() => {
        this.current = undefined;
      });
    this.current = running;
    return running;
  }

  private async checkOnce(): Promise<LeaseCheckSummary> {
    const routes: Partial<Record<TakeoverRoute, number>> = {};
    const expired = await this.deps.store.expiredJobs(LEASE_CHECK_BATCH);
    if (!expired.ok) log("unit.failure", { code: expired.error.code });
    const jobs = expired.ok ? expired.value : [];
    for (const job of jobs) {
      const route = await this.handle(job);
      routes[route] = (routes[route] ?? 0) + 1;
    }
    const recovered = await this.recover();
    return { expired: jobs.length, routes, recovered };
  }

  private routeFor(job: ProcessingJobRecord): TakeoverRoute {
    if (this.deps.tasks.isRunning(job.jobId)) return "leave";
    return routeOf(job, {
      now: this.clock.now(),
      durations: this.deps.settings.durations,
      releaseTried: this.deps.tasks.hasTried(job.jobId),
      taskFree: this.deps.tasks.free,
    });
  }

  /** Handles one expired job; answers the route it took. */
  private async handle(expired: ProcessingJobRecord): Promise<TakeoverRoute> {
    if (this.routeFor(expired) === "leave") return "leave";
    const { store, settings, holder, onQueued } = this.deps;
    const taken = await store.takeOver(expired.jobId, holder, settings.durations.lease);
    if (!taken.ok) {
      log("unit.failure", { code: taken.error.code });
      return "leave";
    }
    // Renewed or taken by another worker meanwhile: not ours to handle.
    if (!taken.value) return "leave";
    const job = taken.value;
    // The route again on the record as taken: a cancel may have arrived since the read.
    const route = this.routeFor(job);
    switch (route) {
      case "leave":
        // Our fresh lease runs out unrenewed and the next check looks again.
        return "leave";
      case "release":
        this.deps.tasks.start(job, recordedEndOf(job));
        return "release";
      case "cut-off": {
        const done = await takeoverStep(store, job, decideCutOff, onQueued);
        if (!done.ok) log("unit.failure", { code: done.error.code, jobId: job.jobId });
        else if (done.value) logReleaseFailed(job.jobId, "SERVICE_UNAVAILABLE");
        return "cut-off";
      }
      case "cancel": {
        // R-14: with the marker set, no recordReadResults or releaseOriginal call.
        const extra = job.releaseMarker ? { releaseMarker: false, recordedEnd: null } : {};
        const done = await takeoverStep(
          store,
          job,
          (view, taken) => decideTakeover(view, taken, extra),
          onQueued,
        );
        if (!done.ok) log("unit.failure", { code: done.error.code, jobId: job.jobId });
        return "cancel";
      }
      case "decide": {
        const done = await takeoverStep(store, job, decideTakeover, onQueued);
        if (!done.ok) log("unit.failure", { code: done.error.code, jobId: job.jobId });
        return "decide";
      }
    }
  }

  /** W10 step 5: queues held jobs with nothing in front. */
  private async recover(): Promise<number> {
    const stranded = await this.deps.store.strandedHeldSessions(LEASE_CHECK_BATCH);
    if (!stranded.ok) {
      log("unit.failure", { code: stranded.error.code });
      return 0;
    }
    let recovered = 0;
    for (const sessionId of stranded.value) {
      const queued = await recoverSession(this.deps.store, sessionId, this.deps.onQueued);
      if (!queued.ok) log("unit.failure", { code: queued.error.code });
      else if (queued.value) recovered += 1;
    }
    return recovered;
  }
}
