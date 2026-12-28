import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import type { Millis, SessionClock } from "@/units/session-privacy/boundary";
import type { SessionPrivacySettings } from "@/units/session-privacy/settings";
import type {
  CallMinute,
  Claim,
  ClaimRenewal,
  ConsentRow,
  DeclarationRow,
  DiscardOverrideAnswer,
  EndingPatch,
  EndingRow,
  EndReason,
  FamilyPatch,
  FamilyWriteAnswer,
  IdleCandidate,
  MarkEndingAnswer,
  RecordAttemptAnswer,
  RequestClaimAnswer,
  SessionCounts,
  SessionRow,
  SessionStore,
  SessionView,
  StoreCall,
  StoreFault,
  StuckEnding,
} from "@/units/session-privacy/store/store";

/*
 * The in-memory session store (code-generation Step 9; Q3 A): the test, skeleton and reader-test
 * profiles' store, refused in `launch`. It makes the same decisions as the PostgreSQL store. Each
 * operation is one synchronous step inside its promise, so it is atomic inside one Node.js process:
 * a claim taken by one runner is "taken" for every other (the `SKIP LOCKED` outcome), and deleting a
 * session removes its rate counts with it (the cascade outcome, R-05). Values are copied in and out,
 * so no caller holds a live row.
 */

interface Entry {
  session: Mutable<SessionRow>;
  consent?: ConsentRow;
  declaration?: DeclarationRow;
  ownerAttempts: Map<string, number>;
  rateCounts: Map<Millis, number>;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** What the in-memory store is built with. */
export interface InMemorySessionStoreOptions {
  readonly clock: SessionClock;
  readonly settings: SessionPrivacySettings;
  /** Test hook: an operation answers the code it returns, applying nothing. */
  readonly fault?: StoreFault;
}

const copy = <T>(value: T): T => structuredClone(value);

/** The in-memory session store. */
export class InMemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, Entry>();
  private readonly calls = new Map<Millis, { calls: number; failed: number }>();
  private readonly starts = new Map<Millis, number>();
  private readonly alerts = new Map<string, Millis>();

  constructor(private readonly options: InMemorySessionStoreOptions) {}

  /** How many sessions the store holds (tests). */
  size(): number {
    return this.sessions.size;
  }

  createSession(
    input: { sessionId: SessionId; now: Millis; isProbe: boolean },
    call?: StoreCall,
  ): Promise<Result<void>> {
    return this.run("createSession", call, () => {
      if (this.sessions.has(input.sessionId)) return fail("INTERNAL", "session ID already in use");
      this.sessions.set(input.sessionId, {
        session: {
          sessionId: input.sessionId,
          state: "ACTIVE",
          revision: 0,
          createdAt: input.now,
          lastActivityAt: input.now,
          isProbe: input.isProbe,
          claimToken: 0,
        },
        ownerAttempts: new Map(),
        rateCounts: new Map(),
      });
      return okVoid();
    });
  }

  readSession(sessionId: SessionId, call?: StoreCall): Promise<Result<SessionView | undefined>> {
    return this.run("readSession", call, () => {
      const entry = this.sessions.get(sessionId);
      if (!entry) return ok(undefined);
      return ok(
        copy({
          session: entry.session,
          ...(entry.consent ? { consent: entry.consent } : {}),
          ...(entry.declaration ? { declaration: entry.declaration } : {}),
          ownerAttempts: Object.fromEntries(entry.ownerAttempts),
        }),
      );
    });
  }

  familyWrite(
    sessionId: SessionId,
    revision: number,
    patch: FamilyPatch,
    call?: StoreCall,
  ): Promise<Result<FamilyWriteAnswer>> {
    return this.run("familyWrite", call, (): Result<FamilyWriteAnswer> => {
      const entry = this.sessions.get(sessionId);
      if (!entry || entry.session.state !== "ACTIVE") return ok("not-active");
      if (entry.session.revision !== revision) return ok("conflict");
      const s = entry.session;
      if (patch.lastActivityAt !== undefined) {
        s.lastActivityAt = patch.lastActivityAt;
        delete s.idleWarningShownAt;
        delete s.idleSkippedAt;
      }
      if (patch.idleWarningShownAt !== undefined) s.idleWarningShownAt = patch.idleWarningShownAt;
      if (patch.answersLockedAt !== undefined) s.answersLockedAt ??= patch.answersLockedAt;
      if (patch.consent) entry.consent = copy(patch.consent);
      if (patch.declaration) entry.declaration = copy(patch.declaration);
      s.revision += 1;
      return ok("written");
    });
  }

  markIdleSkipped(sessionId: SessionId, now: Millis, call?: StoreCall): Promise<Result<void>> {
    return this.run("markIdleSkipped", call, () => {
      const entry = this.sessions.get(sessionId);
      if (entry?.session.state === "ACTIVE") entry.session.idleSkippedAt = now;
      return okVoid();
    });
  }

  selectIdleDue(
    input: { activeBefore: Millis; limit: number },
    call?: StoreCall,
  ): Promise<Result<IdleCandidate[]>> {
    return this.run("selectIdleDue", call, () => {
      const due = [...this.sessions.values()]
        .map((e) => e.session)
        .filter((s) => s.state === "ACTIVE" && s.lastActivityAt <= input.activeBefore)
        .sort(
          (a, b) =>
            nullsFirst(a.idleSkippedAt, b.idleSkippedAt) || a.lastActivityAt - b.lastActivityAt,
        )
        .slice(0, input.limit)
        .map((s) => ({
          sessionId: s.sessionId,
          lastActivityAt: s.lastActivityAt,
          ...(s.idleSkippedAt === undefined ? {} : { idleSkippedAt: s.idleSkippedAt }),
        }));
      return ok(due);
    });
  }

  markEnding(
    sessionId: SessionId,
    input: { reason: EndReason; now: Millis; claimUntil?: Millis; ifLastActivityAt?: Millis },
    call?: StoreCall,
  ): Promise<Result<MarkEndingAnswer>> {
    return this.run("markEnding", call, (): Result<MarkEndingAnswer> => {
      const entry = this.sessions.get(sessionId);
      if (!entry) return ok({ kind: "missing" });
      const s = entry.session;
      if (s.state !== "ACTIVE") return ok({ kind: "already-ending" });
      // The idle end's guard (review-01 R-01): activity since the verdict keeps the session open.
      if (input.ifLastActivityAt !== undefined && s.lastActivityAt !== input.ifLastActivityAt) {
        return ok({ kind: "activity-moved" });
      }
      s.state = "ENDING";
      s.revision += 1;
      const ending: Mutable<EndingRow> = {
        reason: input.reason,
        jobCancelled: false,
        consentedRecordStep: "pending",
        consentedRecordAttempts: 0,
        ownersConfirmed: [],
        ownersAlerted: [],
        cancelAlerted: false,
        cancelAttempts: 0,
        endingSince: input.now,
      };
      if (input.claimUntil === undefined) {
        delete s.claimUntil;
        s.ending = ending;
        return ok({ kind: "marked" });
      }
      s.claimToken += 1;
      s.claimUntil = input.claimUntil;
      ending.lastAttemptAt = input.now;
      s.ending = ending;
      return ok({ kind: "marked", claim: { sessionId, token: s.claimToken } });
    });
  }

  claimForRequest(
    sessionId: SessionId,
    input: { now: Millis; until: Millis },
    call?: StoreCall,
  ): Promise<Result<RequestClaimAnswer>> {
    return this.run("claimForRequest", call, (): Result<RequestClaimAnswer> => {
      const entry = this.sessions.get(sessionId);
      if (!entry) return ok({ kind: "missing" });
      const s = entry.session;
      if (s.state !== "ENDING" || !s.ending) return ok({ kind: "not-ending" });
      if (!claimFree(s, input.now)) return ok({ kind: "held" });
      return ok({ kind: "claimed", claim: this.take(s, input.now, input.until) });
    });
  }

  claimNextForSweep(
    input: {
      now: Millis;
      until: Millis;
      worked: readonly SessionId[];
      dueTolerance: number;
      neverAttemptedOnly: boolean;
    },
    call?: StoreCall,
  ): Promise<Result<Claim | undefined>> {
    return this.run("claimNextForSweep", call, () => {
      const worked = new Set<string>(input.worked);
      const next = [...this.sessions.values()]
        .map((e) => e.session)
        .filter(
          (s) =>
            s.state === "ENDING" &&
            s.ending !== undefined &&
            claimFree(s, input.now) &&
            (s.ending.nextAttemptAt === undefined ||
              s.ending.nextAttemptAt <= input.now + input.dueTolerance) &&
            !worked.has(s.sessionId) &&
            (!input.neverAttemptedOnly || s.ending.lastAttemptAt === undefined),
        )
        .sort(
          (a, b) =>
            nullsFirst(a.ending?.lastAttemptAt, b.ending?.lastAttemptAt) ||
            (a.ending?.endingSince ?? 0) - (b.ending?.endingSince ?? 0),
        )[0];
      return ok(next ? this.take(next, input.now, input.until) : undefined);
    });
  }

  endingWrite(
    claim: Claim,
    patch: EndingPatch,
    renewal: ClaimRenewal,
    call?: StoreCall,
  ): Promise<Result<"written" | "fenced">> {
    return this.run("endingWrite", call, (): Result<"written" | "fenced"> => {
      const s = this.fenced(claim);
      if (!s?.ending) return ok("fenced");
      const e = s.ending as Mutable<EndingRow>;
      if (patch.reason !== undefined) e.reason = patch.reason;
      if (patch.jobCancelled !== undefined) e.jobCancelled = patch.jobCancelled;
      if (patch.consentedRecordStep !== undefined)
        e.consentedRecordStep = patch.consentedRecordStep;
      if (patch.consentedRecordAttempts !== undefined) {
        e.consentedRecordAttempts = patch.consentedRecordAttempts;
      }
      if (patch.consentedRecordAttemptAt !== undefined) {
        e.consentedRecordAttemptAt = patch.consentedRecordAttemptAt;
      }
      if (patch.cancelAttempts !== undefined) e.cancelAttempts = patch.cancelAttempts;
      if (patch.lastAttemptAt !== undefined) e.lastAttemptAt = patch.lastAttemptAt;
      if (patch.nextAttemptAt === null) delete e.nextAttemptAt;
      else if (patch.nextAttemptAt !== undefined) e.nextAttemptAt = patch.nextAttemptAt;
      renew(s, renewal);
      return ok("written");
    });
  }

  countRecordAttempt(
    claim: Claim,
    input: { now: Millis; renewUntil: Millis; maxAttempts: number },
    call?: StoreCall,
  ): Promise<Result<RecordAttemptAnswer>> {
    return this.run("countRecordAttempt", call, (): Result<RecordAttemptAnswer> => {
      const s = this.fenced(claim);
      if (!s?.ending) return ok("fenced");
      const e = s.ending as Mutable<EndingRow>;
      if (e.reason === "discarded" || s.discardRequestedAt !== undefined) return ok("discarded");
      if (e.consentedRecordStep !== "pending" || e.consentedRecordAttempts >= input.maxAttempts) {
        return ok("exhausted");
      }
      e.consentedRecordAttempts += 1;
      e.consentedRecordAttemptAt = input.now;
      e.lastAttemptAt = input.now;
      s.claimUntil = input.renewUntil;
      return ok({ attempts: e.consentedRecordAttempts });
    });
  }

  countOwnerAttempt(
    claim: Claim,
    owner: string,
    input: { now: Millis; renewUntil: Millis },
    call?: StoreCall,
  ): Promise<Result<{ attempts: number } | "fenced">> {
    return this.run("countOwnerAttempt", call, (): Result<{ attempts: number } | "fenced"> => {
      const s = this.fenced(claim);
      if (!s?.ending) return ok("fenced");
      const entry = this.sessions.get(claim.sessionId)!;
      const attempts = (entry.ownerAttempts.get(owner) ?? 0) + 1;
      entry.ownerAttempts.set(owner, attempts);
      (s.ending as Mutable<EndingRow>).lastAttemptAt = input.now;
      s.claimUntil = input.renewUntil;
      return ok({ attempts });
    });
  }

  confirmOwner(
    sessionId: SessionId,
    owner: string,
    call?: StoreCall,
  ): Promise<Result<{ ownersConfirmed: readonly string[] } | "missing">> {
    return this.run(
      "confirmOwner",
      call,
      (): Result<{ ownersConfirmed: readonly string[] } | "missing"> => {
        const e = this.sessions.get(sessionId)?.session.ending as Mutable<EndingRow> | undefined;
        if (!e) return ok("missing");
        if (!e.ownersConfirmed.includes(owner)) e.ownersConfirmed = [...e.ownersConfirmed, owner];
        return ok({ ownersConfirmed: [...e.ownersConfirmed] });
      },
    );
  }

  flagOwnerAlerted(
    sessionId: SessionId,
    owner: string,
    call?: StoreCall,
  ): Promise<Result<boolean>> {
    return this.run("flagOwnerAlerted", call, () => {
      const e = this.sessions.get(sessionId)?.session.ending as Mutable<EndingRow> | undefined;
      if (!e || e.ownersAlerted.includes(owner)) return ok(false);
      e.ownersAlerted = [...e.ownersAlerted, owner];
      return ok(true);
    });
  }

  flagCancelAlerted(sessionId: SessionId, call?: StoreCall): Promise<Result<boolean>> {
    return this.run("flagCancelAlerted", call, () => {
      const e = this.sessions.get(sessionId)?.session.ending as Mutable<EndingRow> | undefined;
      if (!e || e.cancelAlerted) return ok(false);
      e.cancelAlerted = true;
      return ok(true);
    });
  }

  requestDiscard(
    sessionId: SessionId,
    now: Millis,
    call?: StoreCall,
  ): Promise<Result<DiscardOverrideAnswer>> {
    return this.run("requestDiscard", call, (): Result<DiscardOverrideAnswer> => {
      const s = this.sessions.get(sessionId)?.session;
      if (!s) return ok("missing");
      if (s.state === "ACTIVE" || !s.ending) return ok("active");
      if (s.ending.consentedRecordStep !== "pending") return ok("not-pending");
      (s.ending as Mutable<EndingRow>).reason = "discarded";
      s.discardRequestedAt ??= now;
      const attemptAt = s.ending.consentedRecordAttemptAt;
      return ok({
        kind: "overridden",
        ...(attemptAt === undefined ? {} : { consentedRecordAttemptAt: attemptAt }),
      });
    });
  }

  deleteOwnEntries(claim: Claim, call?: StoreCall): Promise<Result<"deleted" | "fenced">> {
    return this.run("deleteOwnEntries", call, (): Result<"deleted" | "fenced"> => {
      if (!this.fenced(claim)) return ok("fenced");
      this.sessions.delete(claim.sessionId);
      return ok("deleted");
    });
  }

  countRate(sessionId: SessionId, minuteStart: Millis, call?: StoreCall): Promise<Result<number>> {
    return this.run("countRate", call, () => {
      const entry = this.sessions.get(sessionId);
      if (!entry) return fail("SESSION_INVALID", "session missing");
      const count = (entry.rateCounts.get(minuteStart) ?? 0) + 1;
      entry.rateCounts.set(minuteStart, count);
      return ok(count);
    });
  }

  addCall(minuteStart: Millis, failed: boolean, call?: StoreCall): Promise<Result<void>> {
    return this.run("addCall", call, () => {
      const row = this.calls.get(minuteStart) ?? { calls: 0, failed: 0 };
      this.calls.set(minuteStart, { calls: row.calls + 1, failed: row.failed + (failed ? 1 : 0) });
      return okVoid();
    });
  }

  addStart(minuteStart: Millis, call?: StoreCall): Promise<Result<void>> {
    return this.run("addStart", call, () => {
      this.starts.set(minuteStart, (this.starts.get(minuteStart) ?? 0) + 1);
      return okVoid();
    });
  }

  takeCalls(before: Millis, call?: StoreCall): Promise<Result<CallMinute[]>> {
    return this.run("takeCalls", call, () => {
      const taken = [...this.calls.entries()]
        .filter(([minute]) => minute < before)
        .sort(([a], [b]) => a - b)
        .map(([minuteStart, row]) => ({ minuteStart, ...row }));
      for (const row of taken) this.calls.delete(row.minuteStart);
      return ok(taken);
    });
  }

  sumStarts(since: Millis, call?: StoreCall): Promise<Result<number>> {
    return this.run("sumStarts", call, () => {
      let total = 0;
      for (const [minute, count] of this.starts) if (minute >= since) total += count;
      return ok(total);
    });
  }

  removeStartsBefore(before: Millis, call?: StoreCall): Promise<Result<number>> {
    return this.run("removeStartsBefore", call, () => {
      let removed = 0;
      for (const minute of [...this.starts.keys()]) {
        if (minute < before) {
          this.starts.delete(minute);
          removed += 1;
        }
      }
      return ok(removed);
    });
  }

  alertDue(
    name: string,
    input: { now: Millis; minGapMs: number },
    call?: StoreCall,
  ): Promise<Result<boolean>> {
    return this.run("alertDue", call, () => {
      const last = this.alerts.get(name);
      if (last !== undefined && last > input.now - input.minGapMs) return ok(false);
      this.alerts.set(name, input.now);
      return ok(true);
    });
  }

  countSessions(endingSince: Millis, call?: StoreCall): Promise<Result<SessionCounts>> {
    return this.run("countSessions", call, () => {
      const counts = { active: 0, ending: 0, endingOverHour: 0 };
      let oldest: Millis | undefined;
      for (const { session } of this.sessions.values()) {
        if (session.state === "ACTIVE") {
          if (!session.isProbe) counts.active += 1;
        } else {
          counts.ending += 1;
          const since = session.ending?.endingSince ?? Infinity;
          if (since <= endingSince) counts.endingOverHour += 1;
          if (session.ending && session.ending.lastAttemptAt === undefined) {
            oldest = oldest === undefined ? since : Math.min(oldest, since);
          }
        }
      }
      return ok(oldest === undefined ? counts : { ...counts, oldestNeverAttemptedSince: oldest });
    });
  }

  listStuckEndings(
    input: { endingSince: Millis; limit: number },
    call?: StoreCall,
  ): Promise<Result<StuckEnding[]>> {
    return this.run("listStuckEndings", call, () => {
      const stuck = [...this.sessions.values()]
        .filter(
          (e) =>
            e.session.state === "ENDING" &&
            e.session.ending !== undefined &&
            e.session.ending.endingSince <= input.endingSince,
        )
        .sort((a, b) => a.session.ending!.endingSince - b.session.ending!.endingSince)
        .slice(0, input.limit)
        .map((e) =>
          copy({
            sessionId: e.session.sessionId,
            ending: e.session.ending!,
            ownerAttempts: Object.fromEntries(e.ownerAttempts),
          }),
        );
      return ok(stuck);
    });
  }

  // ---------- internals ----------

  /** Takes the claim: a new token, `until`, and the session counts as attempted now. */
  private take(s: Mutable<SessionRow>, now: Millis, until: Millis): Claim {
    s.claimToken += 1;
    s.claimUntil = until;
    if (s.ending) (s.ending as Mutable<EndingRow>).lastAttemptAt = now;
    return { sessionId: s.sessionId, token: s.claimToken };
  }

  /** The session when `claim` still holds it, else undefined. */
  private fenced(claim: Claim): Mutable<SessionRow> | undefined {
    const s = this.sessions.get(claim.sessionId)?.session;
    return s && s.state === "ENDING" && s.claimToken === claim.token ? s : undefined;
  }

  /** Runs one operation: a fault hook, then the deadline, then the step itself. */
  private async run<T>(operation: string, call: StoreCall | undefined, step: () => Result<T>) {
    const code = this.options.fault?.(operation);
    if (code) return fail(code, "session store fault");
    if (call?.deadline?.expired()) return fail("STORE_UNAVAILABLE", "the deadline has passed");
    return step();
  }
}

function nullsFirst(a: Millis | undefined, b: Millis | undefined): number {
  if (a === undefined) return b === undefined ? 0 : -1;
  if (b === undefined) return 1;
  return a - b;
}

function claimFree(s: SessionRow, now: Millis): boolean {
  return s.claimUntil === undefined || s.claimUntil < now;
}

function renew(s: Mutable<SessionRow>, renewal: ClaimRenewal): void {
  if (renewal.release) delete s.claimUntil;
  else if (renewal.renewUntil !== undefined) s.claimUntil = renewal.renewUntil;
}
