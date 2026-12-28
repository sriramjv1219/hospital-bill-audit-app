// Discard, "I'm done" and "Start a new check" (code-generation Step 23; W3, W11 step 1, W12, W13;
// BR6.1, BR7.1 to BR7.4; NFR1.5, NFR3.10; CN-SP11, CN-SP12, CN-SP15; performance-design section 3;
// reliability-design sections 4 and 8; NFR Design R-02, R-13, R-14, R-15; Infrastructure Design
// R-02). Each request runs under the route's 10 s deadline:
//
// 1. **One conditional write**: the ENDING write of an ACTIVE session (taking the free claim in the
//    same write), or for a Discard or "Start a new check" on an ENDING session the BR7.1 override
//    (reason `discarded`, `discardRequestedAt`) whatever the claim. If it has not committed by the
//    deadline (7 s for "Start a new check") the request answers 503 and nothing changed. When a
//    record attempt may be in flight, feedback-insights' `deleteSessionData` is asked at once, so
//    its closed marker refuses the attempt's write, and its confirmation is appended.
// 2. **The claim**, only when it is free or expired. With it the ending runs (no attempt starts
//    after the answer time); without it the request waits for the holder, making no attempt.
// 3. **The answer** by 9.5 s (7 s for "Start a new check"): `deletionConfirmed` true only when every
//    owner confirmed; false raises `alert.session-privacy.deletion-pending`. A session row found gone
//    means its ending finished: true, with no alert (R-15). Attempts still in flight at the answer
//    finish after it through `afterOrDetach` (R-02): in `after()` when the host has it, else
//    detached; the claim is released in the write that records the last of them, or expires.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { EndReason } from "@/contracts/types/interfaces/units";
import { Deadline } from "@/contracts/server/deadline";
import { fail, ok } from "@/contracts/server/errors/result";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { log } from "@/contracts/server/log/logger";
import { afterOrDetach } from "@/contracts/server/routes/afterResponse";
import type { Millis } from "@/units/session-privacy/boundary";
import { deleted } from "@/units/session-privacy/model/ending";
import { capped, type ServiceContext } from "@/units/session-privacy/service/context";
import type { EndingRunner, RunOutcome } from "@/units/session-privacy/ending/endingRunner";
import { waitForOwners } from "@/units/session-privacy/ending/waitForOwners";
import type { Claim } from "@/units/session-privacy/store/store";

/** Which end request this is. */
export type EndKind = "discard" | "finish" | "replace";

/** What an end request answers. */
export interface EndAnswer {
  readonly deletionConfirmed: boolean;
}

/** The first write's outcome: the ending is under way (with the claim when taken), or gone. */
type FirstWrite = { readonly kind: "ending"; readonly claim?: Claim } | { readonly kind: "gone" };

const TIME = Symbol("time");

/** The reason an end request writes. */
const reasonOf = (kind: EndKind, reason?: EndReason): EndReason =>
  kind === "finish" ? (reason ?? "finished") : "discarded";

/** Runs end requests; one per process, sharing the runner. */
export class EndRequests {
  constructor(
    private readonly context: ServiceContext,
    private readonly runner: EndingRunner,
  ) {}

  /** The request deadline a caller gave, or the end route's 10 s (scaled). */
  deadlineFor(deadline?: Deadline): Deadline {
    return deadline ?? Deadline.after(this.context.settings.durations.endRouteDeadline);
  }

  /**
   * Ends the session as `kind`. `reason` overrides `finished` for an end that is not a family
   * choice (the idle end through `endSession`).
   */
  async end(
    sessionId: SessionId,
    kind: EndKind,
    given?: Deadline,
    reason?: EndReason,
  ): Promise<Result<EndAnswer>> {
    const d = this.context.settings.durations;
    const deadline = this.deadlineFor(given);
    const answerBy =
      kind === "replace" ? deadline.at(d.startNewWait) : deadline.at(d.endRouteAnswerBy);
    const writeBy = kind === "replace" ? deadline.at(d.startNewWait) : deadline;
    // 1. The ENDING write or the override, committed by the deadline, else 503 and nothing changed.
    const first = await writeBy.race(
      this.firstWrite(sessionId, kind, reasonOf(kind, reason), writeBy),
    );
    if (!first.ok) return fail("STORE_UNAVAILABLE", "the ending could not be written in time");
    if (first.value.kind === "gone") return ok({ deletionConfirmed: true });
    const until = this.context.clock.now() + answerBy.msLeft();
    // 2. The claim, only when free or expired.
    let claim = first.value.claim;
    if (!claim) {
      const claimed = await answerBy.race(
        this.context.store.claimForRequest(sessionId, {
          now: this.context.clock.now(),
          until: this.context.clock.now() + d.claim,
        }),
      );
      if (claimed.ok && claimed.value.kind === "claimed") claim = claimed.value.claim;
      else if (claimed.ok && claimed.value.kind === "missing") {
        return ok({ deletionConfirmed: true });
      }
    }
    // 3. Run with the claim, or wait for its holder. Every read here is capped by the route's
    // deadline: a slow store answers `deletionConfirmed` false in time (NFR1.5; review-01 R-05).
    const confirmed = claim
      ? await this.runUntil(claim, until, deadline)
      : await waitForOwners(this.context, sessionId, until, deadline);
    if (!confirmed) raiseAlert("alert.session-privacy.deletion-pending");
    return ok({ deletionConfirmed: confirmed });
  }

  /** W11 step 1 and W12 step 3, as one conditional write. */
  private async firstWrite(
    sessionId: SessionId,
    kind: EndKind,
    reason: EndReason,
    writeBy: Deadline,
  ): Promise<Result<FirstWrite>> {
    const store = this.context.store;
    const call = { deadline: writeBy };
    // Two rounds: an ACTIVE session that turns ENDING between the read and the write is taken again.
    for (let round = 0; round < 2; round += 1) {
      const read = await store.readSession(sessionId, call);
      if (!read.ok) return read;
      const view = read.value;
      if (!view) return ok({ kind: "gone" });
      const now = this.context.clock.now();
      if (view.session.state === "ACTIVE") {
        const marked = await store.markEnding(
          sessionId,
          { reason, now, claimUntil: now + this.context.settings.durations.claim },
          call,
        );
        if (!marked.ok) return marked;
        if (marked.value.kind === "missing") return ok({ kind: "gone" });
        if (marked.value.kind === "marked") {
          log("session.ending", { reason });
          return ok({
            kind: "ending",
            ...(marked.value.claim ? { claim: marked.value.claim } : {}),
          });
        }
        continue;
      }
      if (kind === "finish") return ok({ kind: "ending" });
      const overridden = await store.requestDiscard(sessionId, now, call);
      if (!overridden.ok) return overridden;
      if (overridden.value === "missing") return ok({ kind: "gone" });
      if (overridden.value === "active") continue;
      if (typeof overridden.value === "object") {
        log("session.discard-override", { reason: "discarded" });
        // The attempt time from the override write itself, not from the read before it: a record
        // attempt counted in between is seen (W12 step 3; BR7.1; review-01 R-04).
        const attemptAt = overridden.value.consentedRecordAttemptAt;
        if (
          attemptAt !== undefined &&
          now - attemptAt < this.context.settings.durations.ownerAttempt
        ) {
          await this.closeFeedbackNow(sessionId, writeBy);
        }
      }
      return ok({ kind: "ending" });
    }
    return fail("STORE_UNAVAILABLE", "the session kept changing");
  }

  /**
   * A record attempt may be in flight: feedback-insights is asked to delete at once, so its closed
   * marker refuses the attempt's write (W12 step 3). Its confirmation is appended without the
   * claim (R-02). A failure here is left to the ending, which asks every unconfirmed owner.
   */
  private async closeFeedbackNow(sessionId: SessionId, deadline: Deadline): Promise<void> {
    const closed = await capped(
      this.context.settings.durations.ownerAttempt,
      () => this.context.peers.feedbackInsights.deleteSessionData(sessionId),
      deadline,
    );
    if (closed.ok) {
      await this.context.store.confirmOwner(sessionId, "feedback-insights", { deadline });
    }
  }

  /**
   * Runs the ending with the claim until it ends or `until` (the answer time). An unfinished run
   * goes on after the answer through `afterOrDetach` (R-02), starting no new attempt, so its claim
   * is released only once its last attempt is recorded. The last read is capped by the route's
   * `deadline`: one that does not answer in time answers false (review-01 R-05).
   */
  private async runUntil(claim: Claim, until: Millis, deadline: Deadline): Promise<boolean> {
    const run = this.runner.run(claim, { startBy: until, limitBy: Number.POSITIVE_INFINITY });
    const stop = new AbortController();
    const settled = await Promise.race([
      run,
      this.context
        .sleep(Math.max(0, until - this.context.clock.now()), stop.signal)
        .then(() => TIME),
    ]);
    stop.abort();
    if (settled !== TIME) return (settled as RunOutcome).deleted;
    afterOrDetach(async () => {
      await run;
    }, this.context.after);
    const read = await deadline.race(this.context.store.readSession(claim.sessionId, { deadline }));
    if (!read.ok) return false;
    if (!read.value) return true;
    return read.value.session.ending ? deleted(read.value.session.ending) : false;
  }
}
