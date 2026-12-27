import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  processSingleton,
  resetProcessSingleton,
} from "@/contracts/server/config/processSingleton";

/*
 * The one start-up setting that guards every `after()` call of session-privacy and of the route
 * boundary (session-privacy Infrastructure Design R-02, Q1 A; code-generation Step 4).
 *
 * - `available` (the default): the host runs `after()` callbacks to their end after the response.
 * - `unavailable`: no code calls `after()`. Next.js's `after()` throws on a host without
 *   `waitUntil` (`node_modules/next/dist/server/after/after-context.js`), so this is how a host is
 *   told never to reach that throw. The hosting decision records which value applies.
 *
 * The value is read once per process; anything other than the two values is refused, so a start
 * with a bad setting stops instead of running. Values come from the environment only.
 */

/** The environment variable of the setting (session-privacy ground rules). */
export const AFTER_RESPONSE_ENV = "SESSION_PRIVACY_AFTER_RESPONSE";

/** The two values of the setting. */
export const AFTER_RESPONSE_MODES = ["available", "unavailable"] as const;
/** Whether the host runs `after()` callbacks. */
export type AfterResponseMode = (typeof AFTER_RESPONSE_MODES)[number];

/** Reads the setting: `available` when unset, refused when it is anything but the two values. */
export function readAfterResponseMode(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Result<AfterResponseMode> {
  const raw = env[AFTER_RESPONSE_ENV] ?? "";
  if (raw === "") return ok("available");
  if ((AFTER_RESPONSE_MODES as readonly string[]).includes(raw)) {
    return ok(raw as AfterResponseMode);
  }
  return fail("VALIDATION_FAILED", `${AFTER_RESPONSE_ENV} must be available or unavailable`);
}

const SINGLETON = "contracts.after-response-mode";

/**
 * The process's mode, read from the environment on first use and then kept. A bad value throws,
 * so the route that first asks answers 500 and logs a fault rather than guessing a mode.
 */
export function afterResponseMode(): AfterResponseMode {
  return processSingleton(SINGLETON, () => {
    const mode = readAfterResponseMode();
    if (!mode.ok) throw new Error(mode.error.reason);
    return mode.value;
  });
}

/** Forgets the kept mode, so the next call reads the environment again (tests). */
export function resetAfterResponseMode(): void {
  resetProcessSingleton(SINGLETON);
}
