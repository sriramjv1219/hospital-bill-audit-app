// The feedback-insights unit (U7): the C12 facade, its SessionDataOwner, the family-route rate
// limiter (CN-37) and the label registration of its log values (CN-29, CN-38). Server only.
import "./boundary";
import type { GuardedSessionStore } from "@/contracts/server/store/guardedSessionStore";
import type { FeedbackClock } from "@/units/feedback-insights/boundary";
import {
  FeedbackInsightsUnit,
  type FeedbackInsightsDeps,
} from "@/units/feedback-insights/facade/feedbackInsightsUnit";
import {
  createRateLimiter,
  type FeedbackRateLimiter,
} from "@/units/feedback-insights/ratelimit/rateLimiter";
import { createSessionFeedbackStore } from "@/units/feedback-insights/session/sessionFeedbackStore";

/** Builds the feedback-insights unit (C12) over its stores and the C10 and C11 readers. */
export function createFeedbackInsights(deps: FeedbackInsightsDeps): FeedbackInsightsUnit {
  return new FeedbackInsightsUnit(deps);
}

/** Builds the feedback-route rate limiter on the unit's guarded session store (NFR7.5; CN-37). */
export function createFeedbackRateLimiter(deps: {
  readonly sessionStore: GuardedSessionStore;
  readonly clock: FeedbackClock;
}): FeedbackRateLimiter {
  return createRateLimiter({
    sessions: createSessionFeedbackStore(deps.sessionStore),
    clock: deps.clock,
  });
}

export { FeedbackInsightsUnit, type FeedbackInsightsDeps, type FeedbackRateLimiter };
export { systemClock, type FeedbackClock } from "@/units/feedback-insights/boundary";
export { registerFeedbackInsightsLabels } from "@/units/feedback-insights/telemetry/labels";
export { InMemoryRecordStore } from "@/units/feedback-insights/store/inMemoryRecordStore";
