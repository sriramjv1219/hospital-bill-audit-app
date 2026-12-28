// `resolveSession` (C7; W2; BR1.2, BR3.7, BR4.1, BR5.5, BR5.6; CN-SP1, CN-SP2, CN-SP14, CN-SP15;
// code-generation Step 20). Every family route resolves its cookie here. A malformed and an unknown
// value take the same path to the same SESSION_INVALID; an ENDING session is SESSION_INVALID unless
// the route resolves for `discard` or `finish`, which answer it with no idle check; an over-idle
// session gets the ENDING write only and SESSION_INVALID. A store failure answers
// STORE_UNAVAILABLE, never a live session. Resolving never counts as activity.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { ResolvedSession, ResolveSessionInput } from "@/contracts/types/interfaces/units";
import type { Deadline } from "@/contracts/server/deadline";
import { fail, ok } from "@/contracts/server/errors/result";
import { parseId } from "@/contracts/server/ids/newId";
import { ResolveSessionInput as ResolveSessionSchema } from "@/contracts/server/schemas/operations";
import { patientDeceasedFrom } from "@/units/session-privacy/model/declarations";
import {
  gatesOf,
  guarded,
  storeCall,
  type ServiceContext,
} from "@/units/session-privacy/service/context";
import { checkIdleEnd, startIdleEnd } from "@/units/session-privacy/service/idleCheck";
import type { SessionView } from "@/units/session-privacy/store/store";

const invalid = () => fail("SESSION_INVALID", "session missing or ended");

/** The answer for a session as the store holds it. */
export function resolvedFrom(view: SessionView, betaEnabled: boolean): ResolvedSession {
  return {
    sessionId: view.session.sessionId,
    gates: gatesOf(view, betaEnabled),
    answersLocked: view.session.answersLockedAt !== undefined,
    patientDeceased: view.declaration ? patientDeceasedFrom(view.declaration) : false,
  };
}

/** `resolveSession` (W2). */
export function resolveSession(
  context: ServiceContext,
  raw: ResolveSessionInput,
  deadline?: Deadline,
): Promise<Result<ResolvedSession>> {
  return guarded(ResolveSessionSchema, raw, async (input) => {
    const parsed = parseId("SessionId", input.cookieValue);
    if (!parsed.ok) return invalid();
    const read = await context.store.readSession(parsed.value, storeCall(deadline));
    if (!read.ok) return read.error.code === "INTERNAL" ? read : fail("STORE_UNAVAILABLE", "read");
    const view = read.value;
    if (!view) return invalid();
    // Step 2: discard and finish answer the session whatever its state, with no idle check.
    if (input.purpose !== undefined) return ok(resolvedFrom(view, context.betaEnabled));
    // Step 3: an ENDING session no longer resolves.
    if (view.session.state !== "ACTIVE") return invalid();
    // Step 4: past its idle end, the ENDING write only, then SESSION_INVALID (CN-SP14). Activity
    // committed while the verdict was made keeps the session open: it is read again and served
    // from what the store now holds (review-01 R-01).
    if ((await checkIdleEnd(context, view.session, deadline)) === "due") {
      const started = await startIdleEnd(context, view.session, deadline);
      if (!started.ok) return fail("STORE_UNAVAILABLE", "the idle end could not be written");
      if (started.value === "ending") return invalid();
      const again = await context.store.readSession(parsed.value, storeCall(deadline));
      if (!again.ok) return fail("STORE_UNAVAILABLE", "read");
      if (!again.value || again.value.session.state !== "ACTIVE") return invalid();
      return ok(resolvedFrom(again.value, context.betaEnabled));
    }
    return ok(resolvedFrom(view, context.betaEnabled));
  });
}
