import "@/units/feedback-insights/boundary";
import type {
  GuardedEntity,
  GuardedSessionStore,
} from "@/contracts/server/store/guardedSessionStore";
import {
  FeedbackRateCount,
  FindingRating,
  InterestClickFlag,
  PlanAnswer,
  RecordWriteToken,
} from "@/units/feedback-insights/model/sessionRows";

/*
 * This unit's session-keyed data (entities.md part 1; change notes CN-25 and CN-35). Every entity
 * is created through the guarded store's `entity<T>` and nowhere else, so every write of this unit
 * checks the closed-session marker in the same atomic step (security-design section 3). The unit
 * never imports `KeyedStore` (lint rule).
 */

/** The key of the one plan answer, Insurance Check flag and write token of a session. */
export const SESSION_ROW_KEY = "session";

/** The five guarded entities of feedback-insights. */
export interface SessionFeedbackStore {
  readonly store: GuardedSessionStore;
  /** Ratings, keyed by finding ID (BR1.4). */
  readonly ratings: GuardedEntity<FindingRating>;
  /** The plan answer, under `SESSION_ROW_KEY` (BR2.1). */
  readonly plan: GuardedEntity<PlanAnswer>;
  /** The Insurance Check flag, under `SESSION_ROW_KEY` (BR3.2). */
  readonly interest: GuardedEntity<InterestClickFlag>;
  /** The record write token, under `SESSION_ROW_KEY` (BR5.9). */
  readonly token: GuardedEntity<RecordWriteToken>;
  /** The feedback-call counter, keyed by the start of its one-minute window (NFR7.5; R-11). */
  readonly rateCount: GuardedEntity<number>;
}

/** Creates this unit's five guarded entities on the owner's guarded store. */
export function createSessionFeedbackStore(store: GuardedSessionStore): SessionFeedbackStore {
  if (store.owner !== "feedback-insights") {
    throw new Error("the session feedback store needs feedback-insights's guarded store");
  }
  return Object.freeze({
    store,
    ratings: store.entity("FindingRating", FindingRating),
    plan: store.entity("PlanAnswer", PlanAnswer),
    interest: store.entity("InterestClickFlag", InterestClickFlag),
    token: store.entity("RecordWriteToken", RecordWriteToken),
    rateCount: store.entity("FeedbackRateCount", FeedbackRateCount.shape.count),
  });
}
