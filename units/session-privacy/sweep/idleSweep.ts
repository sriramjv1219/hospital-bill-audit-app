// The idle sweep (code-generation Step 33; W10, W14 steps 1 to 3; BR5.5 to BR5.7, BR6.4, BR6.6,
// BR6.7; NFR1.6, NFR3.4 to NFR3.7, NFR3.13, NFR14.3, NFR14.4; reliability-design sections 3 to 6
// and 10; NFR Design R-01, R-10, R-15, R-16). The C7 `idleSweep`: the scheduled job
// `session-idle-sweep`, every 60 s, registered with case-processing's worker, whose run lock runs it
// once per interval and on one worker at a time (BR5.7; CN-1, CN-CP8). Each run:
//
// 1. the marking pass (`marking.ts`): every due ACTIVE session gets the ENDING write, before any
//    slow work;
// 2. the ending slots (`slots.ts`): ENDING sessions continued from their recorded progress, 10 at a
//    time, 15 s each, no start after 45 s, every attempt ended by 55 s (scaled);
// 3. housekeeping (`housekeeping.ts`): each owner schema's `remove_expired()`, the 1-hour stuck count
//    and the preparation-unknown count with their alerts, then the counters (`counters.ts`: the
//    per-minute calls, the start surge and the gauges, Step 43);
// 4. `session.sweep` with `processed` (the sessions it ended or continued) and the duration.
//
// The run's stop signal is the job runner's (a lost run lock) together with the worker's own stop
// signal (the host's stop, NFR3.13): once either fires the run starts nothing new, lets attempts in
// flight finish and be recorded, releases their claims and answers what it processed. A store
// failure answers its code after the rest of the run, and the job runner raises
// `alert.scheduled-job-failed`.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { Deadline } from "@/contracts/server/deadline";
import { fail, internal, ok } from "@/contracts/server/errors/result";
import { log, logFault } from "@/contracts/server/log/logger";
import type { EndingRunner } from "@/units/session-privacy/ending/endingRunner";
import type { ServiceContext } from "@/units/session-privacy/service/context";
import {
  checkRemovers,
  housekeeping,
  type ExpiredRowRemover,
  type HousekeepingOutcome,
} from "@/units/session-privacy/sweep/housekeeping";
import { markIdleSessions, type MarkingOutcome } from "@/units/session-privacy/sweep/marking";
import { runEndingSlots, type SlotsOutcome } from "@/units/session-privacy/sweep/slots";

/** The job's name and interval (W10; CN-1). */
export const IDLE_SWEEP_NAME = "session-idle-sweep";
export const IDLE_SWEEP_INTERVAL_S = 60;

/** What one run did, for the tests and for Step 43's gauges. */
export interface SweepRunReport {
  readonly marking: MarkingOutcome;
  readonly slots: SlotsOutcome;
  readonly housekeeping: HousekeepingOutcome;
  /** Distinct sessions ended or continued. */
  readonly processed: number;
  readonly durationMs: number;
}

/** What the sweep is built with. */
export interface IdleSweepDeps {
  readonly context: ServiceContext;
  /** The facade's runner, shared with the end requests (one runner per process). */
  readonly runner: EndingRunner;
  /** Each registered owner schema's `remove_expired()` (none with the in-memory stores). */
  readonly removers?: readonly ExpiredRowRemover[];
  /** The worker's own stop signal (the host's stop), joined to the job runner's. */
  readonly stopSignal?: AbortSignal;
  /** Called with each run's report (tests; Step 43). */
  readonly onReport?: (report: SweepRunReport) => void;
}

/** The stop signal of one run: the runner's, the worker's, or both. */
function joinSignals(...signals: (AbortSignal | undefined)[]): AbortSignal | undefined {
  const present = signals.filter((s): s is AbortSignal => s !== undefined);
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  return AbortSignal.any(present);
}

/** Runs one sweep run (W10 steps 1 to 7). Never throws. */
export async function runIdleSweep(
  deps: IdleSweepDeps & { readonly removers: readonly ExpiredRowRemover[] },
  signal?: AbortSignal,
): Promise<{ report: SweepRunReport; failure?: Result<never> }> {
  const { context } = deps;
  const { durations } = context.settings;
  const runStart = context.clock.now();
  const deadline = Deadline.after(durations.sweepRunBudget, { clock: context.clock });
  const stop = joinSignals(signal, deps.stopSignal);
  const marking = await markIdleSessions(context, {
    startBy: runStart + durations.sweepStartWindow,
    deadline,
    ...(stop ? { signal: stop } : {}),
  });
  const slots = await runEndingSlots(context, deps.runner, {
    runStart,
    deadline,
    ...(stop ? { signal: stop } : {}),
  });
  const kept = await housekeeping(context, {
    removers: deps.removers,
    deadline,
    preparationUnknown: marking.unknown,
  });
  const processed = new Set<SessionId>([...marking.marked, ...slots.worked]).size;
  const durationMs = Math.max(0, context.clock.now() - runStart);
  log("session.sweep", { processed, durationMs });
  const report: SweepRunReport = {
    marking,
    slots,
    housekeeping: kept,
    processed,
    durationMs,
  };
  deps.onReport?.(report);
  const code = marking.failure ?? slots.failure ?? kept.failure;
  return code
    ? { report, failure: fail(code, "the session store failed during the sweep run") }
    : { report };
}

/** Builds the `session-idle-sweep` job. */
export function createIdleSweep(deps: IdleSweepDeps): ScheduledJob {
  const removers = checkRemovers(deps.removers ?? []);
  return Object.freeze({
    name: IDLE_SWEEP_NAME,
    schedule: "every minute",
    intervalSeconds: IDLE_SWEEP_INTERVAL_S,
    run: async (signal?: AbortSignal): Promise<Result<{ processed: number }>> => {
      try {
        const { report, failure } = await runIdleSweep({ ...deps, removers }, signal);
        return failure ?? ok({ processed: report.processed });
      } catch (error) {
        logFault("unit.fault", error, { step: IDLE_SWEEP_NAME });
        return internal();
      }
    },
  });
}
