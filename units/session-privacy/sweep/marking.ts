// The idle sweep's marking pass (code-generation Step 33; W10 steps 1 to 3; BR5.3, BR5.5, BR5.6;
// NFR1.6, NFR3.7; reliability-design section 6; performance-design section 4; NFR Design R-10,
// R-13). It runs first in every sweep run, before any slow work, so a due session is marked ENDING
// within about a minute of its idle end:
//
// 1. Select up to 200 ACTIVE sessions idle 30 minutes or more, never-skipped first, then by
//    `idle_skipped_at` and `last_activity_at` (index `session_active_idle`), so sessions skipped as
//    paused cannot crowd out a newly due one (R-10).
// 2. For each, unless the 2-hour ceiling is already reached on its last activity alone, ask
//    case-processing's `preparationStatus`, 10 at a time, each capped at 2 s (scaled) and at the
//    run's time left. A failed or timed-out answer counts as paused (BR5.6) and is counted for
//    `alert.session-privacy.preparation-unknown`.
// 3. A due session gets the ENDING write only, with no claim (R-13): the first free ending slot of
//    this run takes it. The write is conditional on the `last_activity_at` the verdict was computed
//    from, so a "Keep going" or other activity committed while `preparationStatus` was asked keeps
//    the session open (code-generation review-01 R-01). A session skipped as paused, or because the
//    call failed, gets `idle_skipped_at` in a one-column write that touches neither activity nor the
//    revision.
//
// No new preparation call starts after the run's start window or once the stop signal fired. No
// session ID is logged: only the reason of each ENDING write.
import "@/units/session-privacy/boundary";
import type { ErrorCode } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { Deadline } from "@/contracts/server/deadline";
import { log } from "@/contracts/server/log/logger";
import type { Millis } from "@/units/session-privacy/boundary";
import { ceilingReached, idleAnswer } from "@/units/session-privacy/model/idle";
import { readPreparation } from "@/units/session-privacy/service/idleCheck";
import { storeCall, type ServiceContext } from "@/units/session-privacy/service/context";
import type { IdleCandidate } from "@/units/session-privacy/store/store";

/** What the marking pass did in one run. */
export interface MarkingOutcome {
  /** Sessions it made ENDING (reason `idle`). */
  readonly marked: readonly SessionId[];
  /** Sessions skipped because a report is being prepared. */
  readonly paused: number;
  /** Sessions skipped because `preparationStatus` failed or timed out (BR5.6). */
  readonly unknown: number;
  /** Due sessions left open because activity was committed after they were selected (R-01). */
  readonly activityMoved: number;
  /** Selected sessions left for the next run (the start window passed or the stop signal fired). */
  readonly leftOver: number;
  /** The code of a store failure that stopped the pass, if any. */
  readonly failure?: ErrorCode;
}

/** When the pass may start work: the run's start window, deadline and stop signal. */
export interface MarkingWindow {
  /** No new preparation call or write starts at or after this instant. */
  readonly startBy: Millis;
  /** The run's deadline: every store and peer call is capped by its time left. */
  readonly deadline: Deadline;
  readonly signal?: AbortSignal;
}

type Verdict = "due" | "paused" | "unknown";

/** W10 step 3 for one candidate: due, paused, or unknown (a failed `preparationStatus`). */
async function verdictFor(
  context: ServiceContext,
  candidate: IdleCandidate,
  deadline: Deadline,
): Promise<Verdict> {
  const now = context.clock.now();
  if (ceilingReached(now, candidate.lastActivityAt)) return "due";
  const read = await readPreparation(context, candidate.sessionId, deadline);
  if (!read.answered) return "unknown";
  const idle = idleAnswer({
    now: context.clock.now(),
    lastActivityAt: candidate.lastActivityAt,
    paused: read.preparing,
    ...(read.preparationEndedAt === undefined
      ? {}
      : { preparationEndedAt: read.preparationEndedAt }),
  });
  return idle.idleEndDue ? "due" : "paused";
}

/** Runs the marking pass of one sweep run. */
export async function markIdleSessions(
  context: ServiceContext,
  window: MarkingWindow,
): Promise<MarkingOutcome> {
  const { counts, idleLimitsS } = context.settings;
  const call = storeCall(window.deadline);
  const selected = await context.store.selectIdleDue(
    { activeBefore: context.clock.now() - idleLimitsS.end * 1000, limit: counts.markingBatch },
    call,
  );
  if (!selected.ok) {
    log("unit.failure", { step: "session-idle-sweep", code: selected.error.code });
    return {
      marked: [],
      paused: 0,
      unknown: 0,
      activityMoved: 0,
      leftOver: 0,
      failure: selected.error.code,
    };
  }
  const marked: SessionId[] = [];
  let paused = 0;
  let unknown = 0;
  let activityMoved = 0;
  let failure: ErrorCode | undefined;
  const candidates = selected.value;
  let next = 0;
  const open = () =>
    !window.signal?.aborted && context.clock.now() < window.startBy && !window.deadline.expired();

  // `markingConcurrency` lanes take candidates in order; each lane makes one call at a time.
  const lane = async () => {
    while (next < candidates.length && open()) {
      const candidate = candidates[next]!;
      next += 1;
      const verdict = await verdictFor(context, candidate, window.deadline);
      const now = context.clock.now();
      if (verdict === "due") {
        const written = await context.store.markEnding(
          candidate.sessionId,
          { reason: "idle", now, ifLastActivityAt: candidate.lastActivityAt },
          call,
        );
        if (!written.ok) failure ??= written.error.code;
        else if (written.value.kind === "marked") {
          log("session.ending", { reason: "idle" });
          marked.push(candidate.sessionId);
        } else if (written.value.kind === "activity-moved") activityMoved += 1;
        continue;
      }
      if (verdict === "paused") paused += 1;
      else unknown += 1;
      const skipped = await context.store.markIdleSkipped(candidate.sessionId, now, call);
      if (!skipped.ok) failure ??= skipped.error.code;
    }
  };
  const lanes = Math.min(counts.markingConcurrency, candidates.length);
  await Promise.all(Array.from({ length: lanes }, lane));
  if (failure) log("unit.failure", { step: "session-idle-sweep", code: failure });
  return {
    marked,
    paused,
    unknown,
    activityMoved,
    leftOver: candidates.length - next,
    ...(failure ? { failure } : {}),
  };
}
