// `idleStatus` (C7; W9; BR5.3, BR5.4, BR5.6; CN-SP9, CN-SP10; code-generation Step 20). Read for
// `GET /session/status`, never activity. While a report is being prepared, or while
// case-processing cannot say, the clock is paused: `paused` true, `warn` false, `idleSeconds` 0.
// Otherwise idle time counts from the later of the last activity and the end of preparation. The
// first time `warn` is true, `idleWarningShownAt` is recorded in a write that does not touch
// `lastActivityAt`, and `session.idle-warning` is logged once.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { ids } from "@/contracts/server/schemas/primitives";
import { guarded, isActive, type ServiceContext } from "@/units/session-privacy/service/context";
import { idleFor, readPreparation } from "@/units/session-privacy/service/idleCheck";
import { writeWithRedecide } from "@/units/session-privacy/store/store";

/** What `idleStatus` answers. */
export interface IdleStatus {
  readonly idleSeconds: number;
  readonly warn: boolean;
  readonly paused: boolean;
}

/** `idleStatus` (W9). */
export function idleStatus(context: ServiceContext, raw: SessionId): Promise<Result<IdleStatus>> {
  return guarded(ids.SessionId, raw, async (sessionId) => {
    const read = await context.store.readSession(sessionId);
    if (!read.ok) return read;
    if (!isActive(read.value)) return fail("SESSION_INVALID", "session missing or ended");
    const preparation = await readPreparation(context, sessionId);
    const idle = idleFor(read.value.session, context.clock.now(), preparation);
    const status: IdleStatus = {
      idleSeconds: idle.idleSeconds,
      warn: idle.warn,
      paused: idle.paused,
    };
    if (status.warn && read.value.session.idleWarningShownAt === undefined) {
      const recorded = await writeWithRedecide<boolean>(context.store, sessionId, (view) => {
        if (!isActive(view)) return { answer: ok(false) };
        if (view.session.idleWarningShownAt !== undefined) return { answer: ok(false) };
        return { write: { idleWarningShownAt: context.clock.now() }, then: true };
      });
      // The status is answered even when the warning time could not be written; the next read
      // tries again.
      if (recorded.ok && recorded.value) log("session.idle-warning");
    }
    return ok(status);
  });
}
