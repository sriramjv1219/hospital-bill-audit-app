// A family request's wait when another runner holds the ending claim (code-generation Step 22;
// reliability-design section 4; NFR Design R-02, R-15). It makes no attempt: it re-reads
// `owners_confirmed` every 500 ms (scaled) until every owner has confirmed or the wait ends, and
// answers from what it last read. A session row that is gone means the ending finished: every
// owner confirmed and the own entries were deleted, so it answers true (R-15). Each read is capped
// by the route's deadline when one is given: a read that does not answer in time counts as no
// confirmation, so a slow store answers false within the route's 10 s (review-01 R-05).
import "@/units/session-privacy/boundary";
import type { SessionId } from "@/contracts/types/ids";
import type { Deadline } from "@/contracts/server/deadline";
import type { Millis } from "@/units/session-privacy/boundary";
import { deleted } from "@/units/session-privacy/model/ending";
import type { ServiceContext } from "@/units/session-privacy/service/context";

/** True when every owner confirmed by `until` (the unit clock's milliseconds). */
export async function waitForOwners(
  context: ServiceContext,
  sessionId: SessionId,
  until: Millis,
  deadline?: Deadline,
): Promise<boolean> {
  for (;;) {
    const read = deadline
      ? await deadline.race(context.store.readSession(sessionId, { deadline }))
      : await context.store.readSession(sessionId);
    if (read.ok) {
      const ending = read.value?.session.ending;
      if (!read.value) return true;
      if (ending && deleted(ending)) return true;
    }
    const left = until - context.clock.now();
    if (left <= 0) return false;
    await context.sleep(Math.min(context.settings.durations.reread, left));
  }
}
