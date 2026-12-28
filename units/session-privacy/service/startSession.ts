// `startSession` (C7; W1, W3; BR1.1, BR7.3; CN-SP11; the NFR Design notes `probe` and "replace with
// 7 s"; code-generation Steps 20 and 23). `POST /session` is sent on page load and is not activity:
//
// - a cookie of an ACTIVE session, without `replaceExisting`, keeps that session (`isNew` false,
//   nothing written) unless it is past its idle end, which gets the ENDING write only (R-13) and a
//   new session;
// - with `replaceExisting`, the cookie's session (ACTIVE or ENDING) is ended as discarded first,
//   with the override committed by 7 s and the owner wait stopped at 7 s, and the new session is
//   made in the time left; `previousDeleted` says whether the old one's deletion was confirmed;
// - otherwise a new session: a random ID of at least 128 bits (CN-3), ACTIVE, revision 0.
//
// A `probe` session (only `POST /probe/session`) is marked and not counted in the start counts.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { StartedSession, StartSessionInput } from "@/contracts/types/interfaces/units";
import type { Deadline } from "@/contracts/server/deadline";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId, parseId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import { StartSessionInput as StartSessionSchema } from "@/contracts/server/schemas/operations";
import { guarded, storeCall, type ServiceContext } from "@/units/session-privacy/service/context";
import { checkIdleEnd, startIdleEnd } from "@/units/session-privacy/service/idleCheck";
import type { EndRequests } from "@/units/session-privacy/ending/endRequests";
import { minuteStartOf } from "@/units/session-privacy/store/store";

/** Makes a new ACTIVE session and counts the start (a probe start is not counted). */
async function newSession(
  context: ServiceContext,
  isProbe: boolean,
  deadline?: Deadline,
): Promise<Result<StartedSession["sessionId"]>> {
  const sessionId = newId("SessionId");
  const now = context.clock.now();
  const created = await context.store.createSession(
    { sessionId, now, isProbe },
    storeCall(deadline),
  );
  if (!created.ok) return created;
  if (!isProbe) {
    const counted = await context.store.addStart(minuteStartOf(now), storeCall(deadline));
    // A lost start count only weakens the surge alert; the session itself is answered.
    if (!counted.ok) log("unit.failure", { code: counted.error.code, count: 1 });
  }
  log("session.started");
  return ok(sessionId);
}

/** `startSession` (W1, W3). */
export function startSession(
  context: ServiceContext,
  endings: EndRequests,
  raw: StartSessionInput,
  deadline?: Deadline,
): Promise<Result<StartedSession>> {
  return guarded(StartSessionSchema, raw, async (input): Promise<Result<StartedSession>> => {
    const isProbe = input?.probe === true;
    const cookie = input?.cookieValue ? parseId("SessionId", input.cookieValue) : undefined;
    if (cookie?.ok && !isProbe) {
      const read = await context.store.readSession(cookie.value, storeCall(deadline));
      if (!read.ok) return fail("STORE_UNAVAILABLE", "the session store could not be read");
      const view = read.value;
      if (view && input?.replaceExisting === true) {
        // W3: the old session ends as discarded first (the BR7.1 override on an ENDING one).
        const ended = await endings.end(cookie.value, "replace", endings.deadlineFor(deadline));
        if (!ended.ok) return ended;
        const made = await newSession(context, false, deadline);
        if (!made.ok) return made;
        return ok({
          sessionId: made.value,
          isNew: true,
          previousDeleted: ended.value.deletionConfirmed,
        });
      }
      if (view?.session.state === "ACTIVE") {
        if ((await checkIdleEnd(context, view.session, deadline)) === "not-due") {
          return ok({ sessionId: view.session.sessionId, isNew: false });
        }
        const started = await startIdleEnd(context, view.session, deadline);
        if (!started.ok) return fail("STORE_UNAVAILABLE", "the idle end could not be written");
        // Activity committed while the verdict was made keeps the session (review-01 R-01).
        if (started.value === "kept")
          return ok({ sessionId: view.session.sessionId, isNew: false });
      }
    }
    const made = await newSession(context, isProbe, deadline);
    return made.ok ? ok({ sessionId: made.value, isNew: true }) : made;
  });
}
