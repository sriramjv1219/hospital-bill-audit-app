import "@/units/feedback-insights/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, internal, ok } from "@/contracts/server/errors/result";
import type { LateWriteGuard } from "@/contracts/server/guard/lateWriteGuard";
import { entitiesOwnedBy } from "@/contracts/server/registry/sessionKeyed";
import { ids } from "@/contracts/server/schemas/primitives";
import type { FeedbackClock } from "@/units/feedback-insights/boundary";
import type { SessionFeedbackStore } from "@/units/feedback-insights/session/sessionFeedbackStore";

/*
 * SessionDataDeleter (functional spec W4; NFR Design reliability section 2, R-07; plan Step 9).
 * One 10 s deadline from the start of the call:
 *   1. `markClosed` on the guarded store, with at most 2 s. A failure or time-out answers that
 *      failure and deletes nothing, because deleting without the marker would let a late write land;
 *   2. the in-process guard is closed and waited on until 5 s from the start;
 *   3. `deleteSession` removes the five entities in the remaining time.
 * Safe to repeat: a repeat call answers `{ deleted: true }` again (contracts BR5.4). The Insurance
 * Check total, the stored records and the run history are never touched (BR4.3).
 */

/** The whole deletion's deadline (R-07). */
export const DELETION_DEADLINE_MS = 10_000;
/** The most `markClosed` may take (R-07). */
export const MARK_CLOSED_MS = 2_000;
/** The guard wait ends this long after the start (R-07). */
export const GUARD_WAIT_UNTIL_MS = 5_000;

/** What the deleter needs. */
export interface SessionDataDeleterDeps {
  readonly sessions: SessionFeedbackStore;
  readonly guard: LateWriteGuard;
  readonly clock: FeedbackClock;
}

/** C6 `SessionDataOwner` of feedback-insights. */
export interface SessionDataDeleter {
  deleteSessionData(sessionId: SessionId): Promise<Result<{ deleted: true }>>;
  listSessionKeyedEntities(): readonly string[];
}

/** Creates the SessionDataDeleter. */
export function createSessionDataDeleter(deps: SessionDataDeleterDeps): SessionDataDeleter {
  const { sessions, guard, clock } = deps;
  const store = sessions.store;

  async function remove(sessionId: SessionId): Promise<Result<{ deleted: true }>> {
    const start = clock.now();
    const marked = await store.markClosed(sessionId, { now: start, deadlineMs: MARK_CLOSED_MS });
    if (!marked.ok) return marked;
    const drained = await guard.closeWithin(sessionId, {
      deadlineAt: start + GUARD_WAIT_UNTIL_MS,
      clock,
    });
    if (!drained.ok) return drained;
    // A write still in flight after 5 s is refused by the store's marker, so deletion goes on.
    const now = clock.now();
    const remaining = start + DELETION_DEADLINE_MS - now;
    if (remaining <= 0) return fail("STORE_UNAVAILABLE", "deletion deadline reached");
    const deleted = await store.deleteSession(sessionId, { now, deadlineMs: remaining });
    return deleted.ok ? ok({ deleted: true }) : deleted;
  }

  return Object.freeze({
    async deleteSessionData(sessionId: SessionId): Promise<Result<{ deleted: true }>> {
      if (!ids.SessionId.safeParse(sessionId).success) {
        return fail("VALIDATION_FAILED", "sessionId");
      }
      try {
        return await remove(sessionId);
      } catch {
        return internal("session deletion failed");
      }
    },
    listSessionKeyedEntities(): readonly string[] {
      return entitiesOwnedBy("feedback-insights");
    },
  });
}
