// The idle sweep's housekeeping (code-generation Step 33; W10 step 5; BR5.6, BR6.7; NFR7.3,
// NFR8.3; security-design section 3; observability-design section 4; Infrastructure Design R-10).
// Once per run, after the endings:
//
// - each registered owner schema's `remove_expired()` is called once, as `session_privacy_worker`
//   (the only role that may run it): it removes at most 1,000 expired rows and closed markers and
//   answers only a count. A failure is counted per owner schema and never stops the run;
// - the sessions ENDING for 1 hour or more are counted, and when any are,
//   `alert.session-privacy.ending-stuck` is raised with the count only, which pages the builder
//   (BR6.7);
// - when the marking pass skipped sessions because `preparationStatus` failed,
//   `alert.session-privacy.preparation-unknown` is raised with the count only (BR5.6).
//
// Then the counters and gauges of Step 43 (`counters.ts`): the finished call minutes, the start
// surge, the start-row clean-up and the `session-privacy.*` gauges, including
// `session-privacy.expired-rows` with this run's removed and failed counts (R-10). No session ID is
// ever logged here.
import "@/units/session-privacy/boundary";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { Deadline } from "@/contracts/server/deadline";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { log } from "@/contracts/server/log/logger";
import { checkOwnerSchema } from "@/contracts/server/store/ownerSchemaTemplate";
import { storeCall, type ServiceContext } from "@/units/session-privacy/service/context";
import type { SessionCounts, StoreCall } from "@/units/session-privacy/store/store";
import { runCounters, type CountersOutcome } from "@/units/session-privacy/sweep/counters";

/**
 * The owner schemas on the session server (CN-SP17): feedback-insights first. Each later owner's
 * move to an owner schema adds its name here and to `scripts/session-privacy/owner-migration.ts`
 * (a unit test keeps the two lists equal).
 */
export const OWNER_SCHEMAS = Object.freeze(["session_feedback_insights"] as const);

/** One owner schema's `remove_expired()`, as the worker calls it. */
export interface ExpiredRowRemover {
  readonly schema: string;
  /** Answers how many expired rows and markers were removed (at most 1,000). */
  removeExpired(call?: StoreCall): Promise<Result<number>>;
}

/** How long a session may be ENDING before the builder is paged (BR6.7), unscaled. */
export const ENDING_STUCK_AFTER_MS = 60 * 60 * 1000;

/** What housekeeping did in one run. */
export interface HousekeepingOutcome {
  /** Expired rows and markers removed across every owner schema (R-10 `count`). */
  readonly expiredRemoved: number;
  /** Owner schemas whose `remove_expired()` call failed (R-10 `failed`). */
  readonly expiredFailed: number;
  /** The session counts, when they could be read (for the gauges of Step 43). */
  readonly counts?: SessionCounts;
  /** The counters and gauges of this run (Step 43). */
  readonly counters: CountersOutcome;
  /** The code of a store failure, if any. */
  readonly failure?: ErrorCode;
}

/** Checks a remover list once, when the unit is built: valid and distinct schema names only. */
export function checkRemovers(
  removers: readonly ExpiredRowRemover[],
): readonly ExpiredRowRemover[] {
  const seen = new Set<string>();
  for (const remover of removers) {
    checkOwnerSchema(remover.schema);
    if (seen.has(remover.schema)) throw new Error("an owner schema is listed twice");
    seen.add(remover.schema);
  }
  return Object.freeze([...removers]);
}

/** Runs the housekeeping of one sweep run. */
export async function housekeeping(
  context: ServiceContext,
  input: {
    readonly removers: readonly ExpiredRowRemover[];
    readonly deadline: Deadline;
    /** Sessions the marking pass skipped because `preparationStatus` failed. */
    readonly preparationUnknown: number;
  },
): Promise<HousekeepingOutcome> {
  const call = storeCall(input.deadline);
  let expiredRemoved = 0;
  let expiredFailed = 0;
  const removed = await Promise.all(
    input.removers.map(async (remover) => {
      try {
        return await remover.removeExpired(call);
      } catch {
        return { ok: false as const, error: { code: "INTERNAL" as const, reason: "remover" } };
      }
    }),
  );
  for (const answer of removed) {
    if (answer.ok) expiredRemoved += answer.value;
    else {
      expiredFailed += 1;
      log("unit.failure", { step: "session-idle-sweep", code: answer.error.code });
    }
  }
  if (input.preparationUnknown > 0) {
    raiseAlert("alert.session-privacy.preparation-unknown", { count: input.preparationUnknown });
  }
  const counted = await context.store.countSessions(
    context.clock.now() - ENDING_STUCK_AFTER_MS,
    call,
  );
  let counts: SessionCounts | undefined;
  if (!counted.ok) {
    log("unit.failure", { step: "session-idle-sweep", code: counted.error.code });
  } else {
    counts = counted.value;
    if (counts.endingOverHour > 0) {
      raiseAlert("alert.session-privacy.ending-stuck", { count: counts.endingOverHour });
    }
  }
  const counters = await runCounters(context, {
    call,
    ...(counts ? { counts } : {}),
    expiredRemoved,
    expiredFailed,
  });
  const failure = counted.ok ? counters.failure : counted.error.code;
  return {
    expiredRemoved,
    expiredFailed,
    ...(counts ? { counts } : {}),
    counters,
    ...(failure ? { failure } : {}),
  };
}
