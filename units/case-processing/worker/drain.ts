// The drain (NFR3.5; reliability-design section 5; infrastructure-specification "Worker host
// settings" and review R-06; code-generation Step 37). On the host's stop signal (`SIGTERM`):
//   1. stop claiming processing jobs and stop starting scheduled runs; a scheduled run in progress
//      gets its stop signal, so it starts no new work (session-privacy NFR3.13);
//   2. keep renewing leases and scheduled-run locks, keep the heartbeat, the gauges and the lease
//      check, so a deploy raises neither the "no worker" nor the "worker missing" alert;
//   3. wait for running jobs, release tasks and scheduled runs to end, for at most the drain time
//      (300 s, or the host's grace less 10 s, never under 50 s: a setting, already scaled);
//   4. delete this worker's heartbeat row and exit. A job still running is resumed by another worker
//      through the lease check.
// A second stop signal during the drain changes nothing; the host's forced stop ends the process.
import "@/units/case-processing/boundary";
import { realSleep, type Sleep } from "@/units/case-processing/boundary";

/** The parts the drain drives. */
export interface DrainParts {
  /** Step 1. */
  stopClaiming(): void;
  stopStartingRuns(): void;
  /** Step 3: resolves when running jobs, release tasks and scheduled runs have ended. */
  workIdle(): Promise<void>;
  /** Step 4: stops the timers (leases run out), deletes the heartbeat row. */
  finish(): Promise<void>;
}

/** What the drain is built with. */
export interface DrainDeps {
  readonly parts: DrainParts;
  /** The drain time, already scaled. */
  readonly drainMs: number;
  readonly sleep?: Sleep;
}

/** How a drain ended. */
export type DrainOutcome = "idle" | "drain-time";

/** One worker's drain. */
export class DrainController {
  private draining: Promise<DrainOutcome> | undefined;
  private readonly sleep: Sleep;

  constructor(private readonly deps: DrainDeps) {
    this.sleep = deps.sleep ?? realSleep;
  }

  /** True once the drain started. */
  get started(): boolean {
    return this.draining !== undefined;
  }

  /** Starts the drain, or answers the one already running. */
  drain(): Promise<DrainOutcome> {
    this.draining ??= this.run();
    return this.draining;
  }

  private async run(): Promise<DrainOutcome> {
    const { parts, drainMs } = this.deps;
    parts.stopClaiming();
    parts.stopStartingRuns();
    const timer = new AbortController();
    const idle = parts.workIdle().then(() => "idle" as const);
    const timeUp = this.sleep(drainMs, timer.signal).then(() => "drain-time" as const);
    const outcome = await Promise.race([idle, timeUp]);
    timer.abort();
    await parts.finish();
    return outcome;
  }
}
