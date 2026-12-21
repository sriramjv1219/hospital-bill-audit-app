import "server-only";
import { logFault } from "@/contracts/server/log/logger";

/*
 * The non-awaiting job driver (test-set-quality NFR2.2; reliability-design section 4;
 * code-generation Step 34; change note CN-49, additive). Every `intervalMs` it calls
 * `runner.runDue(now)` and never waits for the previous call: a long hourly job keeps running in
 * its own call while the next tick still starts the one-minute jobs on time, and the runner itself
 * skips a job whose previous run is still going (BR6.2). case-processing's worker adopts it once
 * hosting is chosen; until then `instrumentation.ts` starts it in the dev and E2E (`skeleton`)
 * profile only (contracts/standins/devJobDriver.ts; document-intake Q11 A).
 */

/** What the driver calls: the contracts `JobRunner`, or anything with its `runDue`. */
export interface DueRunner {
  runDue(now: number): Promise<unknown>;
}

/** The timers the driver uses; tests pass fake ones. */
export interface DriverTimers {
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

/** Options of the driver. */
export interface JobDriverOptions {
  /** How often `runDue` is called: 60 s. */
  readonly intervalMs?: number;
  readonly clock?: { now(): number };
  readonly timers?: DriverTimers;
}

/** A started driver. */
export interface JobDriver {
  /** Starts one `runDue` call now, without waiting for any earlier one. */
  tick(): void;
  /** Stops the ticks; calls already started finish on their own. */
  stop(): void;
  /** Calls started and not yet finished. */
  readonly inFlight: number;
}

/** The default interval: one minute, the shortest job interval (BR6.1). */
export const JOB_DRIVER_INTERVAL_MS = 60_000;

const realTimers: DriverTimers = {
  setInterval: (callback, ms) => setInterval(callback, ms),
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

/** Starts calling `runner.runDue` every interval, never awaiting the previous call. */
export function startJobDriver(runner: DueRunner, options: JobDriverOptions = {}): JobDriver {
  const clock = options.clock ?? { now: () => Date.now() };
  const timers = options.timers ?? realTimers;
  let inFlight = 0;
  const tick = () => {
    inFlight += 1;
    void Promise.resolve()
      .then(() => runner.runDue(clock.now()))
      .catch((error: unknown) => logFault("unit.fault", error))
      .finally(() => {
        inFlight -= 1;
      });
  };
  const handle = timers.setInterval(tick, options.intervalMs ?? JOB_DRIVER_INTERVAL_MS);
  return {
    tick,
    stop: () => timers.clearInterval(handle),
    get inFlight() {
      return inFlight;
    },
  };
}
