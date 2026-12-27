import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { BuildProfile } from "@/contracts/server/config/runtimeConfig";
import { fail, ok } from "@/contracts/server/errors/result";
import { MAX_INTERVAL_SECONDS, MIN_INTERVAL_SECONDS } from "@/contracts/server/jobs/limits";

/*
 * The processing worker's settings (case-processing TS-5; infrastructure-specification "Worker
 * settings" and "Test time scale", review R-01 and R-14). This is the one place a duration of the
 * worker or of the contracts `JobRunner` is read from: every duration below is answered already
 * multiplied by the time scale, and SQL receives the scaled values as parameters, never literals.
 *
 * The scale is 1 in every profile but `test`, where the automatic checks may set 1/10. A scale other
 * than 1 outside `test`, or any value outside its range, is refused, so a start with a bad setting
 * stops instead of running. Registration bounds (60 to 86,400 s) are checked on the unscaled
 * interval; only the interval the run lock uses is scaled.
 */

/** The time scales allowed: 1 everywhere, and 1/10 in the `test` profile only (review R-01). */
export const TIME_SCALES = [1, 0.1] as const;

/** A setting the founder may change, with its default and its allowed range (TS-5). */
export interface SettingRange {
  readonly defaultValue: number;
  readonly min: number;
  readonly max: number;
}

/** The changeable settings and their ranges (infrastructure-specification "Worker settings"). */
export const PROCESSING_SETTING_RANGES = Object.freeze({
  /** Jobs one worker runs at once (BR2.5). */
  maxConcurrentJobs: Object.freeze({ defaultValue: 2, min: 1, max: 4 }),
  /** The configured worker count: 1 at the pilot, 2 at 10x (scalability-design section 1). */
  workerCount: Object.freeze({ defaultValue: 1, min: 1, max: 4 }),
  /** The oldest queued job's age that raises the queue-age alert, in seconds (NFR18.2). */
  queueAgeAlertSeconds: Object.freeze({ defaultValue: 60, min: 30, max: 300 }),
  /** The drain on a stop signal, in seconds (reliability-design section 5; review R-06). */
  drainSeconds: Object.freeze({ defaultValue: 300, min: 50, max: 600 }),
} satisfies Record<string, SettingRange>);

/** A changeable setting's name. */
export type ProcessingSettingName = keyof typeof PROCESSING_SETTING_RANGES;

/**
 * The fixed durations, unscaled, in milliseconds (infrastructure-specification "Worker settings"
 * and "Test time scale"; performance-design section 6; reliability-design sections 3 and 6).
 */
export const FIXED_DURATIONS_MS = Object.freeze({
  /** A running job's lease (BR5.1; at most 60 s, NFR3.3). */
  lease: 45_000,
  /** How often a worker renews each lease it holds. */
  leaseRenew: 15_000,
  /** A job with no successful renewal for this long stops without writing (reliability section 3). */
  selfStop: 40_000,
  /** How often the lease check runs (W10). */
  leaseCheck: 30_000,
  /** How often an idle worker looks for work (BR2.5). */
  claimLook: 5_000,
  /** The scheduled-job run lock's lease, its renewal, and the scheduler's tick (NFR3.11). */
  runLockLease: 45_000,
  runLockRenew: 15_000,
  schedulerTick: 60_000,
  /** A scheduled job counts as due this long before its interval has fully passed (review R-07). */
  dueTolerance: 5_000,
  /** The heartbeat and the window in which a heartbeat row counts as live (NFR18.3). */
  heartbeat: 30_000,
  liveWindow: 90_000,
  /** How often the queue and running gauges are sent (BR8.1). */
  gauges: 60_000,
  /** The bill-model step's and the checks step's limit (BR3.7). */
  stepLimit: 60_000,
  /** The one budget the findings and report steps share, from the start of the findings step. */
  buildBudget: 60_000,
  /** `buildFindings` is called only with at least this much of the shared budget left (BR3.6; R-14). */
  buildFindingsFloor: 50_000,
  /** The read budget: 4 minutes, or 8 with photographed pages (BR3.2; D-CD15). */
  readBudgetTyped: 240_000,
  readBudgetPhoto: 480_000,
  /** A job's running time from `startedAt` (BR3.8). */
  jobLimit: 900_000,
  /** `tooLong`: 5 minutes typed and 10 photographed while no first look is ready, then 15 (BR6.2). */
  tooLongTyped: 300_000,
  tooLongPhoto: 600_000,
  tooLongAfterFirstLook: 900_000,
  /** A release task's limit in all (infrastructure-specification R-15). */
  releaseTaskLimit: 60_000,
  /** One store call, connection wait included (NFR3.9). */
  storeCallLimit: 5_000,
  /** The jitter the run-lock tests add to scheduler ticks (reliability-design section 6). */
  testJitter: 3_000,
} as const);

/** The store-call retry backoffs, unscaled, in milliseconds (NFR3.9; D-CD5). */
export const STORE_BACKOFFS_MS = Object.freeze([100, 200, 400] as const);

/**
 * Durations that are not scaled: they are calendar or rate rules, not worker timings. The rate
 * windows count calls per minute (security-design section 2) and the closed-session marker lives
 * 24 hours (the CN-35 pattern); heartbeat rows stale for a day are deleted.
 */
export const UNSCALED_DURATIONS_MS = Object.freeze({
  rateWindow: 60_000,
  closedSessionMarker: 24 * 60 * 60 * 1000,
  staleHeartbeatRow: 24 * 60 * 60 * 1000,
} as const);

/** The calls a session may make in one rate window, per route group (security-design section 2). */
export const RATE_LIMITS = Object.freeze({ start: 30, progress: 60 } as const);

/** The scaled durations a process uses, in milliseconds. */
export type ProcessingDurations = { readonly [K in keyof typeof FIXED_DURATIONS_MS]: number };

/** Everything the worker and `JobRunner` read, already scaled. */
export interface ProcessingSettings {
  readonly profile: BuildProfile;
  readonly timeScale: (typeof TIME_SCALES)[number];
  readonly maxConcurrentJobs: number;
  readonly workerCount: number;
  /** The queue-age alert threshold, scaled. */
  readonly queueAgeAlertMs: number;
  /** The drain time, scaled. */
  readonly drainMs: number;
  readonly durations: ProcessingDurations;
  /** The store-call retry backoffs, scaled. */
  readonly storeBackoffsMs: readonly number[];
}

/** What the settings are read from: the profile and the raw changeable values (as strings or numbers). */
export interface ProcessingSettingsInput {
  readonly profile: BuildProfile;
  readonly maxConcurrentJobs?: string | number;
  readonly workerCount?: string | number;
  readonly queueAgeAlertSeconds?: string | number;
  readonly drainSeconds?: string | number;
  readonly timeScale?: string | number;
}

/** A whole number from a raw value, or undefined when it is not one. */
function wholeNumber(raw: string | number): number | undefined {
  if (typeof raw === "number") return Number.isInteger(raw) ? raw : undefined;
  return /^\d{1,6}$/.test(raw) ? Number(raw) : undefined;
}

function readSetting(
  name: ProcessingSettingName,
  raw: string | number | undefined,
): Result<number> {
  const range = PROCESSING_SETTING_RANGES[name];
  if (raw === undefined || raw === "") return ok(range.defaultValue);
  const value = wholeNumber(raw);
  if (value === undefined || value < range.min || value > range.max) {
    return fail(
      "VALIDATION_FAILED",
      `${name} must be a whole number from ${range.min} to ${range.max}`,
    );
  }
  return ok(value);
}

/**
 * Reads the time scale: 1 when unset, 0.1 only in the `test` profile, anything else refused. Shared
 * with session-privacy, whose durations use the same factor (session-privacy infrastructure-
 * specification "Test time scale").
 */
export function readTimeScale(
  profile: BuildProfile,
  raw: string | number | undefined,
): Result<(typeof TIME_SCALES)[number]> {
  if (raw === undefined || raw === "") return ok(1);
  const value = typeof raw === "number" ? raw : /^(1|0\.1)$/.test(raw) ? Number(raw) : NaN;
  if (value === 1) return ok(1);
  if (value === 0.1) {
    if (profile !== "test") {
      return fail(
        "VALIDATION_FAILED",
        "a time scale other than 1 is allowed only in the test profile",
      );
    }
    return ok(0.1);
  }
  return fail("VALIDATION_FAILED", "the time scale must be 1, or 0.1 in the test profile");
}

/** A duration multiplied by the scale, in whole milliseconds. */
export function scaleMs(ms: number, timeScale: number): number {
  return Math.round(ms * timeScale);
}

/** Reads and checks the processing settings; any value outside its range refuses the start. */
export function readProcessingSettings(input: ProcessingSettingsInput): Result<ProcessingSettings> {
  const timeScale = readTimeScale(input.profile, input.timeScale);
  if (!timeScale.ok) return timeScale;
  const values: Partial<Record<ProcessingSettingName, number>> = {};
  for (const name of Object.keys(PROCESSING_SETTING_RANGES) as ProcessingSettingName[]) {
    const value = readSetting(name, input[name]);
    if (!value.ok) return value;
    values[name] = value.value;
  }
  const scale = timeScale.value;
  const durations = Object.fromEntries(
    Object.entries(FIXED_DURATIONS_MS).map(([name, ms]) => [name, scaleMs(ms, scale)]),
  ) as unknown as ProcessingDurations;
  return ok(
    Object.freeze({
      profile: input.profile,
      timeScale: scale,
      maxConcurrentJobs: values.maxConcurrentJobs!,
      workerCount: values.workerCount!,
      queueAgeAlertMs: scaleMs(values.queueAgeAlertSeconds! * 1000, scale),
      drainMs: scaleMs(values.drainSeconds! * 1000, scale),
      durations: Object.freeze(durations),
      storeBackoffsMs: Object.freeze(STORE_BACKOFFS_MS.map((ms) => scaleMs(ms, scale))),
    }),
  );
}

/** The default settings of a profile at scale 1: what unit tests and the in-app worker start from. */
export function defaultProcessingSettings(profile: BuildProfile = "test"): ProcessingSettings {
  const settings = readProcessingSettings({ profile });
  if (!settings.ok) throw new Error("the default processing settings are out of range");
  return settings.value;
}

/**
 * A registered job's interval as the run lock uses it, in milliseconds: checked unscaled against
 * 60 to 86,400 s (BR6.1), then scaled (infrastructure-specification "Test time scale").
 */
export function scheduledIntervalMs(intervalSeconds: number, timeScale: number): Result<number> {
  if (
    !Number.isInteger(intervalSeconds) ||
    intervalSeconds < MIN_INTERVAL_SECONDS ||
    intervalSeconds > MAX_INTERVAL_SECONDS
  ) {
    return fail("VALIDATION_FAILED", "job interval is outside 60 to 86,400 seconds");
  }
  return ok(scaleMs(intervalSeconds * 1000, timeScale));
}
