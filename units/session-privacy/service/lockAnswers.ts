// `lockAnswers` (C7; W6 step 3; BR2.4, BR4.1; CN-SP6; code-generation Step 20). The chunk route asks
// it before passing the first chunk on: every gate is checked and `answersLockedAt` set in one
// conditional write; a session already locked answers success with no write, so it is safe to
// repeat. From the lock on, consent, declarations and the beta answer are ANSWERS_LOCKED.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { LockAnswersInput as LockAnswersSchema } from "@/contracts/server/schemas/operations";
import { allGatesPassed } from "@/units/session-privacy/model/gates";
import {
  gatesOf,
  guarded,
  isActive,
  type ServiceContext,
} from "@/units/session-privacy/service/context";
import { writeWithRedecide } from "@/units/session-privacy/store/store";

/** `lockAnswers` (W6). */
export function lockAnswers(context: ServiceContext, raw: SessionId): Promise<Result<void>> {
  return guarded(LockAnswersSchema, raw, async (sessionId) => {
    const locked = await writeWithRedecide<"locked" | "already">(
      context.store,
      sessionId,
      (view) => {
        if (!isActive(view)) {
          return { answer: fail("SESSION_INVALID", "session missing or ended") };
        }
        if (view.session.answersLockedAt !== undefined) return { answer: ok("already") };
        if (!allGatesPassed(gatesOf(view, context.betaEnabled))) {
          return { answer: fail("GATE_NOT_PASSED", "a gate is not passed") };
        }
        return { write: { answersLockedAt: context.clock.now() }, then: "locked" };
      },
    );
    if (!locked.ok) return locked;
    if (locked.value === "locked") log("session.answers-locked");
    return ok(undefined);
  });
}
