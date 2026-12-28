// The two lookups for document-intake (W16, W17; BR9.1, BR9.3, BR10.1; CN-DI4; code-generation
// Step 20). `isLive` is always a success `Result`: `live` for an ACTIVE session, `ended` only on a
// positive read of an ENDING session or of no row, and `unavailable` on a malformed ID, any store
// failure or a time-out, so document-intake's sweep never treats a live session as ended by
// mistake. `betaConsentFor` answers the beta consent ID of an agreed tester, whether the session is
// ACTIVE or ENDING, and null otherwise or with the switch off.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { BetaConsentId, SessionId } from "@/contracts/types/ids";
import type { SessionLivenessAnswer } from "@/contracts/types/interfaces/c6";
import { Deadline } from "@/contracts/server/deadline";
import { fail, ok } from "@/contracts/server/errors/result";
import { parseId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import { ids } from "@/contracts/server/schemas/primitives";
import { guarded, type ServiceContext } from "@/units/session-privacy/service/context";

/** A lookup's store read is given at most the store call's 5 s (reliability-design section 2). */
const LOOKUP_LIMIT_MS = 5_000;

/** `isLive` (W16). */
export async function isLive(
  context: ServiceContext,
  raw: SessionId,
): Promise<Result<SessionLivenessAnswer>> {
  const parsed = parseId("SessionId", raw);
  if (!parsed.ok) return ok("unavailable");
  try {
    const deadline = Deadline.after(LOOKUP_LIMIT_MS);
    const read = await deadline.race(context.store.readSession(parsed.value, { deadline }));
    if (!read.ok) {
      log("unit.failure", { code: read.error.code });
      return ok("unavailable");
    }
    if (!read.value) return ok("ended");
    return ok(read.value.session.state === "ACTIVE" ? "live" : "ended");
  } catch {
    log("unit.failure", { code: "INTERNAL" });
    return ok("unavailable");
  }
}

/** `betaConsentFor` (W17). */
export function betaConsentFor(
  context: ServiceContext,
  raw: SessionId,
): Promise<Result<BetaConsentId | null>> {
  return guarded(ids.SessionId, raw, async (sessionId) => {
    if (!context.betaEnabled) return ok(null);
    const deadline = Deadline.after(LOOKUP_LIMIT_MS);
    const read = await deadline.race(context.store.readSession(sessionId, { deadline }));
    if (!read.ok) return fail("STORE_UNAVAILABLE", "the session store could not be read");
    const beta = read.value?.consent?.beta;
    return ok(beta?.answer === "agree" && beta.betaConsentId ? beta.betaConsentId : null);
  });
}
