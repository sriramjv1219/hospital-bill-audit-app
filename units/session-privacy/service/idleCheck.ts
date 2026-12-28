// The idle-end check a request makes (W2 step 4, W1 step 2; BR5.3 to BR5.6; CN-SP14; NFR Design
// R-13), and the idle answer of `idleStatus` (W9). An ACTIVE session whose last activity is 30
// minutes or more ago is asked about: unless the 2-hour ceiling is already reached on its last
// activity alone, case-processing's `preparationStatus` is asked (2 s, scaled, and never past the
// request's deadline). A failed or timed-out answer counts as paused (BR5.6), so the request is
// served. When the end is due the request makes only the ENDING write, with no claim, and the
// sweep does the rest (R-13). That write is conditional on the `lastActivityAt` the verdict was
// computed from: activity committed while `preparationStatus` was asked keeps the session open
// (code-generation review-01 R-01).
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { PreparationStatus } from "@/contracts/types/interfaces/units";
import type { Deadline } from "@/contracts/server/deadline";
import { ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import type { Millis } from "@/units/session-privacy/boundary";
import { ceilingReached, idleAnswer, type IdleAnswer } from "@/units/session-privacy/model/idle";
import { IDLE_LIMITS_S } from "@/units/session-privacy/settings";
import { capped, storeCall, type ServiceContext } from "@/units/session-privacy/service/context";
import type { SessionRow } from "@/units/session-privacy/store/store";

/** What `preparationStatus` said, as the idle clock reads it. */
export interface PreparationRead {
  /** True when case-processing answered; false on a failure or time-out (counts as paused). */
  readonly answered: boolean;
  readonly preparing: boolean;
  readonly preparationEndedAt?: Millis;
}

/** Asks case-processing `preparationStatus`, capped at 2 s (scaled) and the deadline. */
export async function readPreparation(
  context: ServiceContext,
  sessionId: SessionId,
  deadline?: Deadline,
): Promise<PreparationRead> {
  const answer: Result<PreparationStatus> = await capped(
    context.settings.durations.preparationStatus,
    () => context.peers.caseProcessing.preparationStatus(sessionId),
    deadline,
  );
  if (!answer.ok) return { answered: false, preparing: true };
  const ended = answer.value.preparationEndedAt;
  return {
    answered: true,
    preparing: answer.value.preparing,
    ...(ended === undefined ? {} : { preparationEndedAt: Date.parse(ended) }),
  };
}

/** The idle answer of a session from a preparation read (W9 step 3). */
export function idleFor(session: SessionRow, now: Millis, read: PreparationRead): IdleAnswer {
  return idleAnswer({
    now,
    lastActivityAt: session.lastActivityAt,
    paused: read.preparing,
    ...(read.preparationEndedAt === undefined
      ? {}
      : { preparationEndedAt: read.preparationEndedAt }),
  });
}

/** True when the session's last activity is at least the 30-minute idle limit ago. */
export function idleLong(session: SessionRow, now: Millis): boolean {
  return now - session.lastActivityAt >= IDLE_LIMITS_S.end * 1000;
}

/** Whether a request finds the session past its idle end. */
export type IdleEndCheck = "not-due" | "due";

/** W10 step 3 for one ACTIVE session, as a request makes it. */
export async function checkIdleEnd(
  context: ServiceContext,
  session: SessionRow,
  deadline?: Deadline,
): Promise<IdleEndCheck> {
  const now = context.clock.now();
  if (!idleLong(session, now)) return "not-due";
  if (ceilingReached(now, session.lastActivityAt)) return "due";
  const read = await readPreparation(context, session.sessionId, deadline);
  return idleFor(session, context.clock.now(), read).idleEndDue ? "due" : "not-due";
}

/** What starting the idle end did: the session is ending (or gone), or activity kept it open. */
export type IdleEndStart = "ending" | "kept";

/**
 * Starts the idle end of an over-idle session: the ENDING write only, with no claim (R-13),
 * conditional on `session.lastActivityAt`, the value the verdict was computed from (R-01). A
 * session already ENDING or gone needs nothing. Activity committed since the read answers `kept`:
 * the session is live and nothing was written. A failed write is answered, so the caller never
 * serves the session as live after it.
 */
export async function startIdleEnd(
  context: ServiceContext,
  session: Pick<SessionRow, "sessionId" | "lastActivityAt">,
  deadline?: Deadline,
): Promise<Result<IdleEndStart>> {
  const marked = await context.store.markEnding(
    session.sessionId,
    { reason: "idle", now: context.clock.now(), ifLastActivityAt: session.lastActivityAt },
    storeCall(deadline),
  );
  if (!marked.ok) return marked;
  if (marked.value.kind === "activity-moved") return ok("kept");
  if (marked.value.kind === "marked") log("session.ending", { reason: "idle" });
  return ok("ending");
}
