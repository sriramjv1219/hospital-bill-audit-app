// The two counts this unit's routes keep (code-generation Step 26; NFR7.7, NFR3.1, NFR18.1;
// security-design section 5; observability-design section 2):
//
// - **The call limit:** 60 calls a minute per session across the seven state-changing routes, in a
//   fixed one-minute window held in the session store (`session_rate_count`), so the count holds
//   across app processes. The five refusable routes answer RATE_LIMITED (429) from the 61st call;
//   Discard and "I'm done" count but are never refused (BR1.2).
// - **The call count:** one per request of the nine route operations, through the boundary's outcome
//   hook, into the minute's `session_call_count` row, `failed` for INTERNAL and STORE_UNAVAILABLE.
//   The row holds no session ID (R-16).
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { Deadline } from "@/contracts/server/deadline";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { storeCall, type ServiceContext } from "@/units/session-privacy/service/context";
import { SESSION_PRIVACY_COUNTS } from "@/units/session-privacy/settings";
import { minuteStartOf } from "@/units/session-privacy/store/store";

/** Whether a route may refuse a call over the limit. */
export type RateMode = "refusable" | "never-refused";

/** What the outcome hook is told: success or the code answered (no session or input value). */
export type CallOutcome = { readonly ok: true } | { readonly code: string };

/** The codes that count as a failed call (NFR3.1). */
const FAILED_CODES: ReadonlySet<string> = new Set(["INTERNAL", "STORE_UNAVAILABLE"]);

/**
 * Counts one call against the session's limit. A refusable route over the limit answers
 * RATE_LIMITED; a store failure answers its code there, since the call cannot be counted. A
 * never-refused route is answered success whatever the count says.
 */
export async function countCall(
  context: ServiceContext,
  sessionId: SessionId,
  mode: RateMode,
  deadline?: Deadline,
): Promise<Result<void>> {
  const limit = SESSION_PRIVACY_COUNTS.rateLimitPerWindow;
  const counted = await context.store.countRate(
    sessionId,
    minuteStartOf(context.clock.now()),
    storeCall(deadline),
  );
  if (mode === "never-refused") {
    if (!counted.ok) log("unit.failure", { code: counted.error.code });
    return ok(undefined);
  }
  if (!counted.ok) return counted;
  return counted.value > limit
    ? fail("RATE_LIMITED", "too many calls in a minute", limit)
    : ok(undefined);
}

/** Adds one call, failed or not, to the current minute's call count. */
export function recordOutcome(
  context: ServiceContext,
  outcome: CallOutcome,
): Promise<Result<void>> {
  const failed = "code" in outcome && FAILED_CODES.has(outcome.code);
  return context.store.addCall(minuteStartOf(context.clock.now()), failed);
}
