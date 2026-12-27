// session-privacy's settings (code-generation Step 6; NFR3.4 to NFR3.6, NFR1.5, NFR1.6;
// infrastructure-specification "Test time scale"; reliability-design sections 2 to 6;
// performance-design sections 1 and 3). Every timing below is scaled by the one factor shared with
// case-processing's worker (`CASE_PROCESSING_TIME_SCALE`: 1, or 0.1 in the `test` profile only, read
// and checked by `readSessionPrivacyConfig`), so the sweep's claim, its run lock and its interval
// stay in step. The idle limits are not scaled: they are tested with the injected fake clock.
import { scaleMs, TIME_SCALES } from "@/contracts/server/config/processingConfig";

/** The shared time scale: 1, or 0.1 in `test`. */
export type TimeScale = (typeof TIME_SCALES)[number];

/** The scaled durations, unscaled, in milliseconds. */
export const SCALED_DURATIONS_MS = Object.freeze({
  /** How long an ending claim is held before another runner may take it (reliability section 4). */
  claim: 120_000,
  /** The sweep starts no new ending after this much of its run (reliability section 6). */
  sweepStartWindow: 45_000,
  /** The sweep's whole run, inside case-processing's 60 s interval. */
  sweepRunBudget: 55_000,
  /** One session's share of a sweep run. */
  perSessionBudget: 15_000,
  /** One owner's deletion attempt (OWNER_DELETION_POLICY's attempt limit). */
  ownerAttempt: 10_000,
  /** case-processing's `cancel`. */
  cancel: 5_000,
  /** case-processing's `preparationStatus` (CN-SP10). */
  preparationStatus: 2_000,
  /** The end routes' request deadline (Discard, "I'm done", "Start a new check"). */
  endRouteDeadline: 10_000,
  /** When the end routes answer, inside their deadline. */
  endRouteAnswerBy: 9_500,
  /** How long "Start a new check" waits for the old session's deletion (CN-SP11). */
  startNewWait: 7_000,
  /** How often a waiting request re-reads `owners_confirmed`. */
  reread: 500,
  /** The sweep takes a session whose `next_attempt_at` is at most this far ahead (R-16). */
  dueTolerance: 5_000,
  /** The outcome hook's cap before the answer when the host has no `after()` (R-02). */
  outcomeCap: 200,
} as const);

/** The waits after the 1st to 5th failed owner attempt or job cancel, unscaled (R-16). */
export const BACKOFF_WAITS_MS = Object.freeze([1_000, 2_000, 4_000, 8_000, 16_000] as const);

/** The wait after the 6th and every later failure: the next sweep run, unscaled (R-16). */
export const BACKOFF_CEILING_MS = 60_000;

/**
 * The idle limits in seconds, never scaled (NFR3.4, NFR20.2; W9): the warning at 25 minutes, the
 * end at 30, and the 2-hour ceiling counted from the later of the last activity and the end of the
 * last report preparation.
 */
export const IDLE_LIMITS_S = Object.freeze({ warn: 1_500, end: 1_800, ceiling: 7_200 } as const);

/** Counts and sizes (reliability section 6; performance section 1; security section 1). */
export const SESSION_PRIVACY_COUNTS = Object.freeze({
  /** Endings one sweep run works at a time. */
  endingSlots: 10,
  /** Of those, kept for sessions already ENDING, so idle marking never starves them. */
  reservedSlots: 5,
  /** Idle sessions marked ENDING per statement, and the marking statements run at once. */
  markingBatch: 200,
  markingConcurrency: 10,
  /** Calls a session may make in one rate window (security-design section 1). */
  rateLimitPerWindow: 60,
  /** Started sessions in the surge window that raise `alert.session-privacy.start-surge`. */
  startSurge: 300,
} as const);

/**
 * Windows that are not scaled: they are rate and calendar rules, not worker timings (the
 * case-processing `UNSCALED_DURATIONS_MS` pattern).
 */
export const UNSCALED_WINDOWS_MS = Object.freeze({
  /** The rate count's window: one minute. */
  rateWindow: 60_000,
  /** The start-surge alert's window: 10 minutes. */
  startSurgeWindow: 600_000,
  /** How long a start-count row is kept: 15 minutes. */
  startRowsKept: 900_000,
} as const);

/** The scaled durations, in milliseconds. */
export type SessionPrivacyDurations = {
  readonly [K in keyof typeof SCALED_DURATIONS_MS]: number;
};

/** The settings one process runs with. */
export interface SessionPrivacySettings {
  readonly timeScale: TimeScale;
  readonly durations: SessionPrivacyDurations;
  /** The 1st to 5th waits, scaled. */
  readonly backoffWaitsMs: readonly number[];
  /** The 6th and later wait, scaled. */
  readonly backoffCeilingMs: number;
  readonly idleLimitsS: typeof IDLE_LIMITS_S;
  readonly counts: typeof SESSION_PRIVACY_COUNTS;
  readonly windowsMs: typeof UNSCALED_WINDOWS_MS;
}

/**
 * The settings for `timeScale`. The scale itself is checked once, by the configuration reader,
 * against the build profile (a scale other than 1 is refused outside `test`); this refuses any value
 * that is not one of the two scales, so no other factor can reach a duration.
 */
export function sessionPrivacySettings(timeScale: TimeScale): SessionPrivacySettings {
  if (!(TIME_SCALES as readonly number[]).includes(timeScale)) {
    throw new RangeError("the time scale must be 1 or 0.1");
  }
  const durations = Object.fromEntries(
    Object.entries(SCALED_DURATIONS_MS).map(([name, ms]) => [name, scaleMs(ms, timeScale)]),
  ) as SessionPrivacyDurations;
  return Object.freeze({
    timeScale,
    durations: Object.freeze(durations),
    backoffWaitsMs: Object.freeze(BACKOFF_WAITS_MS.map((ms) => scaleMs(ms, timeScale))),
    backoffCeilingMs: scaleMs(BACKOFF_CEILING_MS, timeScale),
    idleLimitsS: IDLE_LIMITS_S,
    counts: SESSION_PRIVACY_COUNTS,
    windowsMs: UNSCALED_WINDOWS_MS,
  });
}
