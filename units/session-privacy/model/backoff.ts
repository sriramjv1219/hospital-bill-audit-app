// The waits after a failed job cancel and after a failed owner attempt (R-16; reliability-design
// section 5; infrastructure-specification corrections). Pure; the waits come from the settings, so
// they follow the shared time scale.
import type { Millis } from "@/units/session-privacy/boundary";
import type { SessionPrivacySettings } from "@/units/session-privacy/settings";

type Waits = Pick<SessionPrivacySettings, "backoffWaitsMs" | "backoffCeilingMs">;

/**
 * The wait after the `failures`-th failure in a row: 1, 2, 4, 8 and 16 s after the 1st to 5th, and
 * 60 s (the next sweep run) after the 6th and every later one. Counts below 1 are refused.
 */
export function waitAfterFailure(failures: number, settings: Waits): number {
  if (!Number.isInteger(failures) || failures < 1) {
    throw new RangeError("the failure count is a whole number from 1");
  }
  return settings.backoffWaitsMs[failures - 1] ?? settings.backoffCeilingMs;
}

/** `next_attempt_at` after a failed cancel, counted in `cancel_attempts` (R-16). */
export function nextCancelAttemptAt(now: Millis, cancelAttempts: number, settings: Waits): Millis {
  return now + waitAfterFailure(cancelAttempts, settings);
}

/**
 * `next_attempt_at` after an owner's failed attempt (R-16). The first 6 attempts run inside one
 * ending with their waits; after the 6th the session waits for the next sweep run.
 */
export function nextOwnerAttemptAt(now: Millis, ownerAttempts: number, settings: Waits): Millis {
  return now + waitAfterFailure(ownerAttempts, settings);
}
