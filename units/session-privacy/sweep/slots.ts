// The idle sweep's ending slots (code-generation Step 33; W10 step 4, W14 steps 1 to 3; BR5.7,
// BR6.4, BR6.6; NFR3.5, NFR3.6, NFR3.13, NFR14.3, NFR14.4; reliability-design sections 3 and 4;
// NFR Design R-01, R-15, R-16). Ten slots work ENDING sessions side by side:
//
// - **Picking a session.** A free slot claims its next session in one statement: an ENDING session
//   whose claim is free or expired, that this run has not worked on, and whose `next_attempt_at` is
//   at most 5 s (scaled) ahead, never-attempted first, then by `last_attempt_at` and `ending_since`.
//   The statement also sets `last_attempt_at`, and racing runners never take the same session
//   (`SKIP LOCKED`). The five reserved slots ask for a never-attempted session first, and take the
//   plain order only when none is waiting, so idle marking or a backlog of stuck sessions never
//   starves a new ending (NFR3.5, R-15).
// - **One visit per session per run (R-01).** The run's worked set, kept in memory only and never
//   logged, is passed to every claim; a session released part-way waits for the next run. The
//   slots take their claims one at a time, so every claim carries every session claimed before it.
// - **Budgets.** A session gets at most 15 s of the run, no attempt or wait starts after 45 s, and
//   every attempt's full limit ends by 55 s (all scaled), so the run ends inside its 60 s interval.
//   The runner waits for its attempts in flight, records them, and releases the claim in that same
//   write before the slot takes its next session.
// - **The stop signal.** Once it fires no slot claims a new session and no runner starts a new
//   attempt; attempts in flight finish and are recorded (NFR3.13).
import "@/units/session-privacy/boundary";
import type { ErrorCode } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { Deadline } from "@/contracts/server/deadline";
import { log } from "@/contracts/server/log/logger";
import type { Millis } from "@/units/session-privacy/boundary";
import type { EndingRunner, RunOutcome } from "@/units/session-privacy/ending/endingRunner";
import { storeCall, type ServiceContext } from "@/units/session-privacy/service/context";
import type { SessionPrivacySettings } from "@/units/session-privacy/settings";
import type { Claim } from "@/units/session-privacy/store/store";

/** The slot arithmetic of one run (reliability-design section 3, "The arithmetic holds"). */
export interface SlotPlan {
  readonly slots: number;
  readonly reserved: number;
  /** Starts per slot per run when every session uses its whole budget: at 0, 15 and 30 s. */
  readonly startsPerSlot: number;
  /** Starts per run at that worst case: 30. */
  readonly startsPerRun: number;
}

/** The slot arithmetic for `settings`. */
export function slotPlan(settings: SessionPrivacySettings): SlotPlan {
  const { counts, durations } = settings;
  const startsPerSlot = Math.ceil(durations.sweepStartWindow / durations.perSessionBudget);
  return {
    slots: counts.endingSlots,
    reserved: counts.reservedSlots,
    startsPerSlot,
    startsPerRun: startsPerSlot * counts.endingSlots,
  };
}

/** When the slots may work, in the unit clock's milliseconds. */
export interface SlotsWindow {
  /** When the run started. */
  readonly runStart: Millis;
  /** The run's deadline (55 s, scaled): caps every store call. */
  readonly deadline: Deadline;
  readonly signal?: AbortSignal;
}

/** What the slots did in one run. */
export interface SlotsOutcome {
  /** The sessions the run took a claim on, in claim order (the worked set). */
  readonly worked: readonly SessionId[];
  /** Sessions whose ending finished in this run (every owner confirmed, own entries deleted). */
  readonly deleted: number;
  /** The code of a store failure that stopped a slot, if any. */
  readonly failure?: ErrorCode;
}

/** Runs the ending slots of one sweep run, sharing the facade's runner (one runner per process). */
export async function runEndingSlots(
  context: ServiceContext,
  runner: EndingRunner,
  window: SlotsWindow,
): Promise<SlotsOutcome> {
  const { durations } = context.settings;
  const plan = slotPlan(context.settings);
  const startBy = window.runStart + durations.sweepStartWindow;
  const runEnd = window.runStart + durations.sweepRunBudget;
  const call = storeCall(window.deadline);
  const worked: SessionId[] = [];
  let deleted = 0;
  let failure: ErrorCode | undefined;
  const now = () => context.clock.now();
  const open = () => !window.signal?.aborted && now() < startBy && !window.deadline.expired();

  const claimNext = async (neverAttemptedOnly: boolean): Promise<Claim | undefined | "failed"> => {
    const claimed = await context.store.claimNextForSweep(
      {
        now: now(),
        until: now() + durations.claim,
        worked: [...worked],
        dueTolerance: durations.dueTolerance,
        neverAttemptedOnly,
      },
      call,
    );
    if (!claimed.ok) {
      failure ??= claimed.error.code;
      return "failed";
    }
    return claimed.value;
  };

  // Claims are taken one at a time, and each claimed session joins the worked set before the next
  // claim is sent. Otherwise a claim still waiting for a connection carries an older worked set,
  // and can take again a session another slot claimed and already released (R-01).
  let claiming: Promise<unknown> = Promise.resolve();
  const claimInTurn = (reserved: boolean): Promise<Claim | undefined | "failed"> => {
    const turn = claiming.then(async () => {
      if (!open()) return undefined;
      let claim = reserved ? await claimNext(true) : undefined;
      if (claim === undefined) claim = await claimNext(false);
      if (claim !== undefined && claim !== "failed") worked.push(claim.sessionId);
      return claim;
    });
    claiming = turn.catch(() => undefined);
    return turn;
  };

  const slot = async (reserved: boolean) => {
    while (open()) {
      const claim = await claimInTurn(reserved);
      if (claim === undefined || claim === "failed") return;
      const sessionStart = now();
      const sessionEnd = sessionStart + durations.perSessionBudget;
      const outcome: RunOutcome = await runner.run(claim, {
        startBy: Math.min(sessionEnd, startBy),
        limitBy: Math.min(sessionEnd, runEnd),
        ...(window.signal ? { signal: window.signal } : {}),
      });
      if (outcome.stop === "deleted") deleted += 1;
      if (outcome.stop === "store") failure ??= "STORE_UNAVAILABLE";
    }
  };

  await Promise.all(
    Array.from({ length: plan.slots }, (_unused, index) => slot(index < plan.reserved)),
  );
  if (failure) log("unit.failure", { step: "session-idle-sweep", code: failure });
  return { worked, deleted, ...(failure ? { failure } : {}) };
}
