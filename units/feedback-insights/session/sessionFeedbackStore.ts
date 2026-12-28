import "@/units/feedback-insights/boundary";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  InMemoryGuardedSessionStore,
  type GuardedEntity,
  type GuardedSessionStore,
  type GuardedStoreDelay,
  type GuardedStoreFault,
} from "@/contracts/server/store/guardedSessionStore";
import { PgGuardedSessionStore } from "@/contracts/server/store/pgGuardedSessionStore";
import type { PgPoolLike } from "@/contracts/server/store/pgTransaction";
import type { FeedbackClock } from "@/units/feedback-insights/boundary";
import type { FeedbackSessionConfig } from "@/units/feedback-insights/session/sessionStoreConfig";
import { createFeedbackSessionPool } from "@/units/feedback-insights/store/pg/pool";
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

/*
 * feedback-insights' GuardedSessionStore, chosen by profile (session-privacy security-design
 * section 3; Q3 A; code-generation Step 19): the in-memory store in `test`, `skeleton` and
 * `reader-test`, and the shared PostgreSQL library on the owner schema `session_feedback_insights`
 * elsewhere. The migration process builds no store.
 */

/** feedback-insights' owner schema on the session server. */
export const FI_OWNER_SCHEMA = "session_feedback_insights";

/** What the store is built with. */
export interface FeedbackSessionStoreOptions {
  readonly config: FeedbackSessionConfig;
  readonly clock: FeedbackClock;
  /** Test hooks of the in-memory store. */
  readonly fault?: GuardedStoreFault;
  readonly delay?: GuardedStoreDelay;
  /** A pool already built (tests); otherwise one is built from the configuration. */
  readonly pool?: PgPoolLike;
}

/** The store for this process's profile. */
export function feedbackSessionStore(
  options: FeedbackSessionStoreOptions,
): Result<GuardedSessionStore> {
  const { config } = options;
  if (config.inMemory) {
    return ok(
      new InMemoryGuardedSessionStore("feedback-insights", {
        clock: options.clock,
        ...(options.fault ? { fault: options.fault } : {}),
        ...(options.delay ? { delay: options.delay } : {}),
      }),
    );
  }
  if (config.process === "migration") {
    return fail("VALIDATION_FAILED", "the migration step builds no session store");
  }
  let pool = options.pool;
  if (!pool) {
    if (!config.databaseUrl) return fail("VALIDATION_FAILED", "no owner-schema credential");
    const made = createFeedbackSessionPool({
      process: config.process,
      connectionString: config.databaseUrl,
      profile: config.profile,
    });
    if (!made.ok) return made;
    pool = made.value;
  }
  return ok(
    new PgGuardedSessionStore({ owner: "feedback-insights", schema: FI_OWNER_SCHEMA, pool }),
  );
}
