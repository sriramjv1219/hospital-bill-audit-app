// The ending runner (code-generation Step 22; W11 steps 2 to 6, W14 steps 1 and 2; BR6.1 to BR6.6;
// NFR3.5, NFR3.6, NFR3.8 to NFR3.10, NFR8.4 to NFR8.6; reliability-design sections 3 to 5;
// performance-design section 3; NFR Design R-14, R-15, R-16). It continues one ENDING session from
// its recorded progress under a claim, never repeating a finished step:
//
// 1. **Cancel** the session's job (5 s, scaled). On a failure `cancel_attempts` is raised,
//    `next_attempt_at` is set from it (1, 2, 4, 8, 16 s, then 60 s), `alert.job-cancel-failed` is
//    raised only when this ending's `cancel_alerted` flips, and the claim is released: no owner is
//    asked to delete before the job is cancelled (contracts BR5.7).
// 2. **The consented record**, while pending: each attempt is counted first in one claim-token write
//    that re-checks the reason and `discardRequestedAt`; a discard makes the step `not-needed`; the
//    4th failed attempt makes it `dropped` with `alert.consented-record-dropped`.
// 3. **Owners**, in parallel: each attempt is counted (renewing the claim) before it is made, with
//    10 s per attempt and waits of 1, 2, 4, 8 and 16 s; from the 6th failure, one attempt per visit,
//    `alert.owner-delete-failed` once per owner per ending (`owners_alerted`, R-14) and
//    `next_attempt_at` 60 s on (R-16).
// 4. **Own entries**, in one statement, once every owner has confirmed.
//
// Every write carries the claim token; a refused write means another runner took over, and this one
// stops at once (BR6.6). An attempt, or a wait and the attempt after it, starts only inside the
// window it is given: before `startBy`, and only if its full limit ends by `limitBy` (the sweep's
// 15 s and 55 s; for a family request `limitBy` is open, so an attempt started before the answer
// runs to its own limit and is recorded after it). When the runner stops on an unfinished session
// it releases the claim in the write that records its last attempt.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { StoreConsentedRecordOutput } from "@/contracts/types/interfaces/units";
import { raiseAlert } from "@/contracts/server/log/alerts";
import type { LogStep } from "@/contracts/server/log/events";
import { log } from "@/contracts/server/log/logger";
import type { DeletionOwner } from "@/contracts/server/registry/sessionKeyed";
import type { Millis } from "@/units/session-privacy/boundary";
import {
  nextCancelAttemptAt,
  nextOwnerAttemptAt,
  waitAfterFailure,
} from "@/units/session-privacy/model/backoff";
import {
  afterStoreAttempt,
  CONSENTED_RECORD_MAX_ATTEMPTS,
  consentedRecordDecision,
  deleted,
  OWNER_ALERT_AFTER_ATTEMPTS,
  pendingOwners,
  type StoreAttemptAnswer,
} from "@/units/session-privacy/model/ending";
import { capped, type ServiceContext } from "@/units/session-privacy/service/context";
import type {
  Claim,
  EndingPatch,
  EndingRow,
  SessionView,
} from "@/units/session-privacy/store/store";

/** When attempts may start and when their limits must end, in the unit clock's milliseconds. */
export interface RunWindow {
  /** No attempt or wait starts at or after this instant. */
  readonly startBy: Millis;
  /** Every attempt's full limit must end by this instant (`Infinity` for a family request). */
  readonly limitBy: Millis;
  /**
   * The sweep's stop signal (W10 step 7; NFR3.13): once it fires no new attempt or wait starts,
   * and an attempt in flight still runs to its limit and is recorded.
   */
  readonly signal?: AbortSignal;
}

/** Why a run stopped. */
export type RunStop =
  "deleted" | "gone" | "window" | "cancel-failed" | "owners-pending" | "fenced" | "store";

/** What a run ended with. */
export interface RunOutcome {
  readonly stop: RunStop;
  /** True when every owner on the deletion list has confirmed (CN-SP12 `deletionConfirmed`). */
  readonly deleted: boolean;
}

/** The step name of an owner's deletion, for its log lines and alert. */
export const ownerStep = (owner: DeletionOwner): LogStep => `delete-${owner}`;

/** An owner's visit in one run. */
type OwnerVisit =
  | { readonly kind: "confirmed" }
  | { readonly kind: "fenced" }
  | { readonly kind: "store" }
  | { readonly kind: "waiting"; readonly nextAttemptAt?: Millis };

const toAttemptAnswer = (answer: Result<StoreConsentedRecordOutput>): StoreAttemptAnswer => {
  if (!answer.ok) return { ok: false };
  return answer.value.stored
    ? { ok: true, stored: true }
    : { ok: true, stored: false, reason: "nothing-to-store" };
};

/** Runs ENDING sessions to their end (W11). One runner serves every caller of a process. */
export class EndingRunner {
  constructor(private readonly context: ServiceContext) {}

  private get durations() {
    return this.context.settings.durations;
  }

  private now(): Millis {
    return this.context.clock.now();
  }

  /** True when an attempt of `limitMs` may start now within `window`. */
  private fits(window: RunWindow, limitMs: number, waitMs = 0): boolean {
    if (window.signal?.aborted) return false;
    const now = this.now();
    return now + waitMs < window.startBy && now + waitMs + limitMs <= window.limitBy;
  }

  private renewUntil(): Millis {
    return this.now() + this.durations.claim;
  }

  private async read(claim: Claim): Promise<Result<SessionView | undefined>> {
    return this.context.store.readSession(claim.sessionId);
  }

  /** Writes `patch` under the claim and releases it; answers false when fenced or failed. */
  private async release(claim: Claim, patch: EndingPatch = {}): Promise<boolean> {
    const written = await this.context.store.endingWrite(claim, patch, { release: true });
    return written.ok && written.value === "written";
  }

  /** Continues the session from its recorded progress under `claim`, within `window`. */
  async run(claim: Claim, window: RunWindow): Promise<RunOutcome> {
    const first = await this.read(claim);
    if (!first.ok) return this.stopOnStore(claim);
    let view = first.value;
    if (!view) return { stop: "gone", deleted: true };
    let ending = view.session.ending;
    if (view.session.state !== "ENDING" || !ending) return { stop: "fenced", deleted: false };

    // Step 2: the job.
    if (!ending.jobCancelled) {
      const cancelled = await this.cancelStep(claim, ending, window);
      if (cancelled !== "cancelled") return { stop: cancelled, deleted: false };
    }

    // Step 3: the consented record.
    const recorded = await this.recordStep(claim, window);
    if (recorded !== "decided") return { stop: recorded, deleted: false };

    // Step 4: owners, in parallel.
    const again = await this.read(claim);
    if (!again.ok) return this.stopOnStore(claim);
    view = again.value;
    if (!view) return { stop: "gone", deleted: true };
    ending = view.session.ending;
    if (!ending) return { stop: "fenced", deleted: false };
    const visits = await Promise.all(
      pendingOwners(ending).map((owner) => this.ownerVisit(claim, owner, view!, window)),
    );
    if (visits.some((v) => v.kind === "fenced")) return { stop: "fenced", deleted: false };

    // Step 5: own entries, once every owner has confirmed.
    const after = await this.read(claim);
    if (!after.ok) return this.stopOnStore(claim);
    if (!after.value) return { stop: "gone", deleted: true };
    const progress = after.value.session.ending;
    if (!progress) return { stop: "fenced", deleted: false };
    if (deleted(progress)) {
      const removed = await this.context.store.deleteOwnEntries(claim);
      if (!removed.ok) return this.stopOnStore(claim, true);
      if (removed.value === "fenced") return { stop: "fenced", deleted: true };
      log("session.ended", { reason: progress.reason, step: "delete-own-entries" });
      return { stop: "deleted", deleted: true };
    }
    const next = visits
      .map((v) => (v.kind === "waiting" ? v.nextAttemptAt : undefined))
      .filter((at): at is Millis => at !== undefined);
    const nextAttemptAt = next.length > 0 ? Math.min(...next) : null;
    const released = await this.release(claim, { nextAttemptAt });
    if (!released) return { stop: "fenced", deleted: false };
    const stop = visits.some((v) => v.kind === "store") ? "store" : "owners-pending";
    return { stop, deleted: false };
  }

  private async stopOnStore(claim: Claim, allConfirmed = false): Promise<RunOutcome> {
    // The release is best effort: if it fails too, the claim expires on its own (2 minutes).
    await this.release(claim).catch(() => false);
    return { stop: "store", deleted: allConfirmed };
  }

  /** W11 step 2. */
  private async cancelStep(
    claim: Claim,
    ending: EndingRow,
    window: RunWindow,
  ): Promise<"cancelled" | "cancel-failed" | "window" | "fenced"> {
    if (!this.fits(window, this.durations.cancel)) {
      return (await this.release(claim)) ? "window" : "fenced";
    }
    const cancelled = await capped(this.durations.cancel, () =>
      this.context.peers.caseProcessing.cancel(claim.sessionId),
    );
    const now = this.now();
    if (cancelled.ok) {
      const written = await this.context.store.endingWrite(
        claim,
        { jobCancelled: true, lastAttemptAt: now },
        { renewUntil: this.renewUntil() },
      );
      return written.ok && written.value === "written" ? "cancelled" : "fenced";
    }
    const attempts = ending.cancelAttempts + 1;
    const flagged = await this.context.store.flagCancelAlerted(claim.sessionId);
    if (flagged.ok && flagged.value) {
      raiseAlert("alert.job-cancel-failed", { step: "cancel-job", code: cancelled.error.code });
    }
    const released = await this.release(claim, {
      cancelAttempts: attempts,
      lastAttemptAt: now,
      nextAttemptAt: nextCancelAttemptAt(now, attempts, this.context.settings),
    });
    return released ? "cancel-failed" : "fenced";
  }

  /** W11 step 3: until the step is decided, or the window or claim ends. */
  private async recordStep(
    claim: Claim,
    window: RunWindow,
  ): Promise<"decided" | "window" | "fenced" | "gone" | "store"> {
    const store = this.context.store;
    for (;;) {
      const read = await this.read(claim);
      if (!read.ok) return "store";
      const view = read.value;
      if (!view) return "gone";
      const ending = view.session.ending;
      if (!ending) return "fenced";
      if (ending.consentedRecordStep !== "pending") return "decided";
      const decision = consentedRecordDecision({
        reason: ending.reason,
        discardRequested: view.session.discardRequestedAt !== undefined,
        storageConsent: view.consent?.storageConsent ?? "unanswered",
        attempts: ending.consentedRecordAttempts,
      });
      if (decision !== "attempt") {
        const written = await store.endingWrite(
          claim,
          { consentedRecordStep: decision },
          { renewUntil: this.renewUntil() },
        );
        if (!written.ok) return "store";
        if (written.value === "fenced") return "fenced";
        if (decision === "dropped") {
          raiseAlert("alert.consented-record-dropped", { step: "consented-record" });
        }
        return "decided";
      }
      if (!this.fits(window, this.durations.ownerAttempt)) {
        return (await this.release(claim)) ? "window" : "fenced";
      }
      const counted = await store.countRecordAttempt(claim, {
        now: this.now(),
        renewUntil: this.renewUntil(),
        maxAttempts: CONSENTED_RECORD_MAX_ATTEMPTS,
      });
      if (!counted.ok) return "store";
      if (counted.value === "fenced") return "fenced";
      // A discard, or no attempt left: read again and decide (not-needed or dropped).
      if (counted.value === "discarded" || counted.value === "exhausted") continue;
      const attempts = counted.value.attempts;
      const answer = await capped(this.durations.ownerAttempt, () =>
        this.context.peers.feedbackInsights.storeConsentedRecord(claim.sessionId),
      );
      const step = afterStoreAttempt(toAttemptAnswer(answer), attempts);
      if (step !== "pending") {
        const written = await store.endingWrite(
          claim,
          { consentedRecordStep: step },
          { renewUntil: this.renewUntil() },
        );
        if (!written.ok) return "store";
        if (written.value === "fenced") return "fenced";
        if (step === "dropped") {
          raiseAlert("alert.consented-record-dropped", { step: "consented-record" });
        }
        return "decided";
      }
      const wait = waitAfterFailure(attempts, this.context.settings);
      if (!this.fits(window, this.durations.ownerAttempt, wait)) {
        const released = await this.release(claim, { nextAttemptAt: this.now() + wait });
        return released ? "window" : "fenced";
      }
      await this.context.sleep(wait, window.signal);
    }
  }

  /** W11 step 4 for one owner. */
  private async ownerVisit(
    claim: Claim,
    owner: DeletionOwner,
    view: SessionView,
    window: RunWindow,
  ): Promise<OwnerVisit> {
    const store = this.context.store;
    let attempts = view.ownerAttempts[owner] ?? 0;
    // After the 6th attempt, one attempt per visit (W11 step 4; R-16).
    const onlyOne = attempts >= OWNER_ALERT_AFTER_ATTEMPTS;
    for (;;) {
      if (!this.fits(window, this.durations.ownerAttempt)) return { kind: "waiting" };
      const counted = await store.countOwnerAttempt(claim, owner, {
        now: this.now(),
        renewUntil: this.renewUntil(),
      });
      if (!counted.ok) return { kind: "store" };
      if (counted.value === "fenced") return { kind: "fenced" };
      attempts = counted.value.attempts;
      const answer = await capped(this.durations.ownerAttempt, () =>
        this.context.peers.owners[owner].deleteSessionData(claim.sessionId),
      );
      if (answer.ok) {
        const confirmed = await store.confirmOwner(claim.sessionId, owner);
        return confirmed.ok ? { kind: "confirmed" } : { kind: "store" };
      }
      if (attempts >= OWNER_ALERT_AFTER_ATTEMPTS) {
        const flagged = await store.flagOwnerAlerted(claim.sessionId, owner);
        if (flagged.ok && flagged.value) {
          raiseAlert("alert.owner-delete-failed", {
            step: ownerStep(owner),
            code: answer.error.code,
          });
        }
      }
      const now = this.now();
      if (onlyOne || attempts >= OWNER_ALERT_AFTER_ATTEMPTS) {
        return {
          kind: "waiting",
          nextAttemptAt: nextOwnerAttemptAt(now, attempts, this.context.settings),
        };
      }
      const wait = waitAfterFailure(attempts, this.context.settings);
      if (!this.fits(window, this.durations.ownerAttempt, wait)) {
        return { kind: "waiting", nextAttemptAt: now + wait };
      }
      await this.context.sleep(wait, window.signal);
    }
  }
}
