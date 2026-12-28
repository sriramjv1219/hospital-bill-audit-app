// The idle sweep's counters and gauges (code-generation Step 43; NFR3.1, NFR7.3, NFR18.1, NFR18.4;
// observability-design sections 2 and 3; Infrastructure Design R-10). Run once per sweep run, inside
// housekeeping, after the owner schemas' `remove_expired()` and the session counts:
//
// 1. **The call minutes.** Every finished minute of `session_call_count` is read and deleted in one
//    statement (one transaction); once that has committed, one `session-privacy.calls` line per
//    minute is written with `count` and `failed`. A missed run leaves the rows for the next run, and
//    a repeated or overlapping run cannot read a row twice, because the first one deleted it
//    (review-02 R-16). Only a process stopping between the commit and the log lines loses them.
// 2. **The start surge.** The non-probe starts of the last ten minutes, the current minute included,
//    are summed. Over 300 raises `alert.session-privacy.start-surge` with the sum as its count, at
//    most once per 10 minutes: `alert_state` records the raise in the same write that decides it.
// 3. **Clean-up.** Start-count rows older than 15 minutes are deleted.
// 4. **The gauges.** `session-privacy.active` (probe sessions excluded), `session-privacy.ending`
//    with `durationMs` the age of the oldest ending never attempted (0 when none),
//    `session-privacy.ending-over-1h`, and `session-privacy.expired-rows` with `count` (expired owner
//    rows removed this run) and `failed` (owner schemas whose `remove_expired()` failed, R-10).
//
// A store failure in one part is logged by its code and the other parts still run. No line carries a
// session ID: the counters hold none, and the gauges carry counts and durations only.
import "@/units/session-privacy/boundary";
import type { ErrorCode } from "@/contracts/types/errors";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { log } from "@/contracts/server/log/logger";
import type { Millis } from "@/units/session-privacy/boundary";
import type { ServiceContext } from "@/units/session-privacy/service/context";
import {
  minuteStartOf,
  type SessionCounts,
  type StoreCall,
} from "@/units/session-privacy/store/store";

/** The alert name kept in `alert_state` for the start surge. */
export const START_SURGE_ALERT = "alert.session-privacy.start-surge";

const MINUTE_MS = 60_000;

/** What the counters did in one run. */
export interface CountersOutcome {
  /** The finished call minutes emitted (one `session-privacy.calls` line each). */
  readonly callMinutes: number;
  /** The non-probe starts of the last ten minutes, when they could be read. */
  readonly startSum?: number;
  /** Whether this run raised the start-surge alert. */
  readonly surgeRaised: boolean;
  /** Start-count rows older than 15 minutes deleted. */
  readonly startRowsRemoved: number;
  /** The code of the first store failure, if any. */
  readonly failure?: ErrorCode;
}

/** What the counters are given by housekeeping. */
export interface CountersInput {
  readonly call: StoreCall;
  /** The session counts housekeeping read, when it could. */
  readonly counts?: SessionCounts;
  /** Expired owner rows removed this run, and owner schemas whose removal failed (R-10). */
  readonly expiredRemoved: number;
  readonly expiredFailed: number;
}

/** The start of the ten-minute surge window ending in the minute holding `now`. */
export function surgeWindowStart(now: Millis, windowMs: number): Millis {
  return minuteStartOf(now) - (windowMs - MINUTE_MS);
}

/** The gauges' `durationMs` for the oldest never-attempted ending: 0 when there is none. */
export function oldestNeverAttemptedAge(now: Millis, counts: SessionCounts): number {
  const since = counts.oldestNeverAttemptedSince;
  return since === undefined ? 0 : Math.max(0, now - since);
}

/** Runs the counters and gauges of one sweep run. Never throws. */
export async function runCounters(
  context: ServiceContext,
  input: CountersInput,
): Promise<CountersOutcome> {
  const { store, clock, settings } = context;
  const now = clock.now();
  let failure: ErrorCode | undefined;
  const failed = (code: ErrorCode) => {
    log("unit.failure", { step: "session-idle-sweep", code });
    failure ??= code;
  };

  // 1. The finished call minutes, read and deleted together, then one line each after the commit.
  let callMinutes = 0;
  const taken = await store.takeCalls(minuteStartOf(now), input.call);
  if (taken.ok) {
    for (const minute of taken.value) {
      log("session-privacy.calls", { count: minute.calls, failed: minute.failed });
      callMinutes += 1;
    }
  } else failed(taken.error.code);

  // 2. The start surge over the last ten minutes, raised at most once per 10 minutes.
  let startSum: number | undefined;
  let surgeRaised = false;
  const windowMs = settings.windowsMs.startSurgeWindow;
  const summed = await store.sumStarts(surgeWindowStart(now, windowMs), input.call);
  if (summed.ok) {
    startSum = summed.value;
    if (startSum > settings.counts.startSurge) {
      const due = await store.alertDue(START_SURGE_ALERT, { now, minGapMs: windowMs }, input.call);
      if (!due.ok) failed(due.error.code);
      else if (due.value) {
        raiseAlert(START_SURGE_ALERT, { count: startSum });
        surgeRaised = true;
      }
    }
  } else failed(summed.error.code);

  // 3. Start rows older than 15 minutes.
  let startRowsRemoved = 0;
  const removed = await store.removeStartsBefore(
    now - settings.windowsMs.startRowsKept,
    input.call,
  );
  if (removed.ok) startRowsRemoved = removed.value;
  else failed(removed.error.code);

  // 4. The gauges: counts and durations only.
  if (input.counts) {
    log("session-privacy.active", { count: input.counts.active });
    log("session-privacy.ending", {
      count: input.counts.ending,
      durationMs: oldestNeverAttemptedAge(now, input.counts),
    });
    log("session-privacy.ending-over-1h", { count: input.counts.endingOverHour });
  }
  log("session-privacy.expired-rows", {
    count: input.expiredRemoved,
    failed: input.expiredFailed,
  });

  return {
    callMinutes,
    ...(startSum !== undefined ? { startSum } : {}),
    surgeRaised,
    startRowsRemoved,
    ...(failure ? { failure } : {}),
  };
}
