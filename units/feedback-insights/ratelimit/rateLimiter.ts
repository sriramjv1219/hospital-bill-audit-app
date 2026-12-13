import "@/units/feedback-insights/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, internal, okVoid } from "@/contracts/server/errors/result";
import { ids } from "@/contracts/server/schemas/primitives";
import type { FeedbackClock } from "@/units/feedback-insights/boundary";
import {
  FEEDBACK_CALLS_PER_MINUTE,
  RATE_COUNTER_TTL_MS,
} from "@/units/feedback-insights/model/sessionRows";
import type { SessionFeedbackStore } from "@/units/feedback-insights/session/sessionFeedbackStore";

/*
 * RateLimiter (NFR7.5; NFR Design R-11; plan Step 9): at most 60 feedback calls per session in each
 * fixed one-minute window. The count is one atomic `incrementIfOpen` on the guarded store, so it is
 * shared by every process, and the counter expires 2 minutes after its window starts. Every call
 * counts, including one whose body is then refused. After deletion has started the counter is
 * refused like any other write (`SESSION_INVALID`).
 */

/** The length of one rate window. */
export const RATE_WINDOW_MS = 60 * 1000;

/** The start of the one-minute window `now` falls in. */
export function windowStartOf(now: number): number {
  return Math.floor(now / RATE_WINDOW_MS) * RATE_WINDOW_MS;
}

/** The family-route rate limit hook (CN-37). */
export interface FeedbackRateLimiter {
  /** Counts the call; `RATE_LIMITED` above 60 in the window. */
  check(sessionId: SessionId): Promise<Result<void>>;
}

/** What the limiter needs. */
export interface RateLimiterDeps {
  readonly sessions: SessionFeedbackStore;
  readonly clock: FeedbackClock;
}

/** Creates the RateLimiter. */
export function createRateLimiter(deps: RateLimiterDeps): FeedbackRateLimiter {
  const { sessions, clock } = deps;
  return Object.freeze({
    async check(sessionId: SessionId): Promise<Result<void>> {
      if (!ids.SessionId.safeParse(sessionId).success) {
        return fail("VALIDATION_FAILED", "sessionId");
      }
      const windowStart = windowStartOf(clock.now());
      const counted = await sessions.rateCount
        .incrementIfOpen(sessionId, String(windowStart), {
          expiresAt: windowStart + RATE_COUNTER_TTL_MS,
        })
        .catch(() => internal("rate counter failed"));
      if (!counted.ok) return counted;
      return counted.value > FEEDBACK_CALLS_PER_MINUTE
        ? fail("RATE_LIMITED", "too many feedback calls")
        : okVoid();
    },
  });
}
