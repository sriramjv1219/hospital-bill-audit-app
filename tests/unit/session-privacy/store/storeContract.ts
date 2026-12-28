// The session store port's shared suite (code-generation Steps 9, 13 and 14): the in-memory store
// runs it under Jest and the PostgreSQL store runs it against the throwaway database. Synthetic
// sessions only; every instant comes from the test's own fixed clock.
import type { SessionId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import {
  minuteStartOf,
  writeWithRedecide,
  type ConsentRow,
  type SessionStore,
} from "@/units/session-privacy/store/store";

/** A store under test and how to tidy it up. */
export interface StoreUnderTest {
  readonly store: SessionStore;
  /** Starts a second handle on the same rows (a second process), when the store has one. */
  readonly second?: () => Promise<SessionStore>;
  cleanup(): Promise<void>;
}

/** 2026-12-27 09:00:00 UTC, on a whole minute. */
export const T0 = Date.UTC(2026, 11, 27, 9, 0, 0);
const S = 1_000;
const MIN = 60 * S;

const consent = (at: number, processingConsent: "given" | "declined" = "given"): ConsentRow => ({
  noticeVersion: "notice-2026-12-27",
  consentWordingVersion: "consent-2026-12-27",
  processingConsent,
  noticeShownAt: at,
  processingDecidedAt: at,
  storageConsent: "unanswered",
});

/** Registers the shared suite. `make` builds a fresh, empty store for each test. */
export function storeContract(make: () => Promise<StoreUnderTest>): void {
  let t: StoreUnderTest;
  let store: SessionStore;
  beforeEach(async () => {
    t = await make();
    store = t.store;
  });
  afterEach(async () => {
    await t.cleanup();
  });

  const start = async (at = T0, isProbe = false): Promise<SessionId> => {
    const sessionId = newId("SessionId");
    const created = await store.createSession({ sessionId, now: at, isProbe });
    if (!created.ok) throw new Error(`createSession: ${created.error.code}`);
    return sessionId;
  };
  const view = async (sessionId: SessionId) => {
    const read = await store.readSession(sessionId);
    if (!read.ok) throw new Error(`readSession: ${read.error.code}`);
    return read.value;
  };
  const ending = async (at = T0, claimUntil?: number) => {
    const sessionId = await start(at);
    const marked = await store.markEnding(sessionId, { reason: "idle", now: at, claimUntil });
    if (!marked.ok || marked.value.kind !== "marked") throw new Error("markEnding");
    return { sessionId, claim: marked.value.claim };
  };

  describe("sessions and family writes", () => {
    it("creates an ACTIVE session at revision 0 and reads it back with nothing else", async () => {
      const sessionId = await start(T0, true);
      expect(await view(sessionId)).toEqual({
        session: {
          sessionId,
          state: "ACTIVE",
          revision: 0,
          createdAt: T0,
          lastActivityAt: T0,
          isProbe: true,
          claimToken: 0,
        },
        ownerAttempts: {},
      });
      expect(await view(newId("SessionId"))).toBeUndefined();
    });

    it("writes only on the revision read, raising it, and answers not-active once ENDING", async () => {
      const sessionId = await start();
      expect(await store.familyWrite(sessionId, 0, { consent: consent(T0) })).toEqual({
        ok: true,
        value: "written",
      });
      expect(await store.familyWrite(sessionId, 0, { lastActivityAt: T0 + S })).toEqual({
        ok: true,
        value: "conflict",
      });
      const after = await view(sessionId);
      expect(after?.session.revision).toBe(1);
      expect(after?.consent).toEqual(consent(T0));
      await store.markEnding(sessionId, { reason: "finished", now: T0 + S });
      expect(await store.familyWrite(sessionId, 2, { lastActivityAt: T0 + 2 * S })).toEqual({
        ok: true,
        value: "not-active",
      });
      expect(await store.familyWrite(newId("SessionId"), 0, { lastActivityAt: T0 })).toEqual({
        ok: true,
        value: "not-active",
      });
    });

    it("clears the warning and the skip mark on activity, and never moves the lock", async () => {
      const sessionId = await start();
      await store.familyWrite(sessionId, 0, { idleWarningShownAt: T0 + 25 * MIN });
      await store.markIdleSkipped(sessionId, T0 + 31 * MIN);
      let s = (await view(sessionId))?.session;
      expect([s?.idleWarningShownAt, s?.idleSkippedAt, s?.revision]).toEqual([
        T0 + 25 * MIN,
        T0 + 31 * MIN,
        1,
      ]);
      await store.familyWrite(sessionId, 1, {
        lastActivityAt: T0 + 32 * MIN,
        answersLockedAt: T0 + 32 * MIN,
      });
      await store.familyWrite(sessionId, 2, { answersLockedAt: T0 + 40 * MIN });
      s = (await view(sessionId))?.session;
      expect(s?.idleWarningShownAt).toBeUndefined();
      expect(s?.idleSkippedAt).toBeUndefined();
      expect(s?.answersLockedAt).toBe(T0 + 32 * MIN);
    });

    it("decides again after a conflict, at most 3 times, then STORE_UNAVAILABLE", async () => {
      const sessionId = await start();
      let interfere = 1;
      // Another process writes between each read and write while `interfere` lasts.
      const racing = new Proxy(store, {
        get(target, prop) {
          if (prop === "familyWrite") {
            return async (...args: Parameters<SessionStore["familyWrite"]>) => {
              if (interfere > 0) {
                interfere -= 1;
                await target.familyWrite(args[0], args[1], { lastActivityAt: T0 + S });
              }
              return target.familyWrite(...args);
            };
          }
          const value = Reflect.get(target, prop) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      let decisions = 0;
      const once = await writeWithRedecide(racing, sessionId, () => {
        decisions += 1;
        return { write: { declaration: declared(T0) }, then: "done" };
      });
      expect(once).toEqual({ ok: true, value: "done" });
      expect(decisions).toBe(2);
      expect((await view(sessionId))?.declaration).toEqual(declared(T0));
      interfere = Number.POSITIVE_INFINITY;
      let always = 0;
      const stuck = await writeWithRedecide(racing, sessionId, () => {
        always += 1;
        return { write: { lastActivityAt: T0 + 2 * S }, then: "never" };
      });
      expect(stuck.ok ? "" : stuck.error.code).toBe("STORE_UNAVAILABLE");
      expect(always).toBe(3);
      const ended = await writeWithRedecide(store, newId("SessionId"), () => ({
        write: { lastActivityAt: T0 },
        then: "never",
      }));
      expect(ended.ok ? "" : ended.error.code).toBe("SESSION_INVALID");
    });
  });

  describe("marking and claims", () => {
    it("selects idle sessions never-skipped first, then by skip time and activity", async () => {
      const fresh = await start(T0 - 40 * MIN);
      const older = await start(T0 - 50 * MIN);
      const skipped = await start(T0 - 60 * MIN);
      await store.markIdleSkipped(skipped, T0 - MIN);
      await start(T0 - 10 * MIN); // not idle long enough
      const due = await store.selectIdleDue({ activeBefore: T0 - 30 * MIN, limit: 10 });
      expect(due.ok && due.value.map((c) => c.sessionId)).toEqual([older, fresh, skipped]);
      const one = await store.selectIdleDue({ activeBefore: T0 - 30 * MIN, limit: 1 });
      expect(one.ok && one.value.map((c) => c.sessionId)).toEqual([older]);
    });

    it("marks ENDING once, with or without the claim", async () => {
      const free = await start();
      expect(await store.markEnding(free, { reason: "idle", now: T0 })).toEqual({
        ok: true,
        value: { kind: "marked" },
      });
      const freeView = await view(free);
      expect(freeView?.session).toMatchObject({ state: "ENDING", claimToken: 0 });
      expect(freeView?.session.claimUntil).toBeUndefined();
      expect(freeView?.session.ending).toEqual({
        reason: "idle",
        jobCancelled: false,
        consentedRecordStep: "pending",
        consentedRecordAttempts: 0,
        ownersConfirmed: [],
        ownersAlerted: [],
        cancelAlerted: false,
        cancelAttempts: 0,
        endingSince: T0,
      });
      expect(await store.markEnding(free, { reason: "discarded", now: T0 })).toEqual({
        ok: true,
        value: { kind: "already-ending" },
      });
      const held = await start();
      const marked = await store.markEnding(held, {
        reason: "discarded",
        now: T0,
        claimUntil: T0 + 2 * MIN,
      });
      expect(marked).toEqual({
        ok: true,
        value: { kind: "marked", claim: { sessionId: held, token: 1 } },
      });
      expect((await view(held))?.session.ending?.lastAttemptAt).toBe(T0);
      expect(await store.markEnding(newId("SessionId"), { reason: "idle", now: T0 })).toEqual({
        ok: true,
        value: { kind: "missing" },
      });
    });

    it("R-01: the idle ENDING write applies only while last activity is still the value read", async () => {
      const sessionId = await start(T0 - 31 * MIN);
      const read = await view(sessionId);
      const verdictFrom = read!.session.lastActivityAt;
      // "Keep going" commits after the idle verdict was read.
      expect(
        await store.familyWrite(sessionId, read!.session.revision, { lastActivityAt: T0 }),
      ).toEqual({ ok: true, value: "written" });
      expect(
        await store.markEnding(sessionId, {
          reason: "idle",
          now: T0,
          ifLastActivityAt: verdictFrom,
        }),
      ).toEqual({ ok: true, value: { kind: "activity-moved" } });
      const kept = await view(sessionId);
      expect(kept?.session).toMatchObject({
        state: "ACTIVE",
        lastActivityAt: T0,
        revision: read!.session.revision + 1,
      });
      expect(kept?.session.ending).toBeUndefined();
      // With the value now held, the write applies.
      expect(
        await store.markEnding(sessionId, { reason: "idle", now: T0, ifLastActivityAt: T0 }),
      ).toEqual({ ok: true, value: { kind: "marked" } });
      expect(
        await store.markEnding(sessionId, { reason: "idle", now: T0, ifLastActivityAt: T0 }),
      ).toEqual({ ok: true, value: { kind: "already-ending" } });
      expect(
        await store.markEnding(newId("SessionId"), {
          reason: "idle",
          now: T0,
          ifLastActivityAt: T0,
        }),
      ).toEqual({ ok: true, value: { kind: "missing" } });
    });

    it("gives a family request the claim only when it is free or expired, whatever next_attempt_at says", async () => {
      const { sessionId, claim } = await ending(T0, T0 + 2 * MIN);
      await store.endingWrite(claim!, { nextAttemptAt: T0 + 10 * MIN }, {});
      const held = await store.claimForRequest(sessionId, { now: T0 + MIN, until: T0 + 3 * MIN });
      expect(held).toEqual({ ok: true, value: { kind: "held" } });
      const taken = await store.claimForRequest(sessionId, {
        now: T0 + 2 * MIN + S,
        until: T0 + 4 * MIN,
      });
      expect(taken).toEqual({
        ok: true,
        value: { kind: "claimed", claim: { sessionId, token: 2 } },
      });
      const active = await start();
      expect(await store.claimForRequest(active, { now: T0, until: T0 + MIN })).toEqual({
        ok: true,
        value: { kind: "not-ending" },
      });
    });

    it("gives the sweep due sessions only, never-attempted first, skipping the worked set", async () => {
      const attempted = await ending(T0 - 10 * MIN, T0 - 5 * MIN); // claim expired, attempted
      const fresh = await ending(T0 - 5 * MIN); // never attempted
      const sweep = (worked: SessionId[] = [], neverAttemptedOnly = false) =>
        store.claimNextForSweep({
          now: T0,
          until: T0 + 2 * MIN,
          worked,
          dueTolerance: 5 * S,
          neverAttemptedOnly,
        });
      const first = await sweep();
      expect(first.ok && first.value?.sessionId).toBe(fresh.sessionId);
      const second = await sweep([fresh.sessionId], true);
      expect(second).toEqual({ ok: true, value: undefined });
      const third = await sweep([fresh.sessionId]);
      expect(third.ok && third.value?.sessionId).toBe(attempted.sessionId);
      // Both are now held: nothing is left to take.
      expect(await sweep()).toEqual({ ok: true, value: undefined });
    });

    it("honours next_attempt_at with the due tolerance", async () => {
      const { sessionId, claim } = await ending(T0, T0 + 2 * MIN);
      await store.endingWrite(claim!, { nextAttemptAt: T0 + 60 * S }, { release: true });
      const at = (now: number) =>
        store.claimNextForSweep({
          now,
          until: now + 2 * MIN,
          worked: [],
          dueTolerance: 5 * S,
          neverAttemptedOnly: false,
        });
      expect(await at(T0 + 54 * S)).toEqual({ ok: true, value: undefined });
      const due = await at(T0 + 55 * S);
      expect(due.ok && due.value?.sessionId).toBe(sessionId);
    });

    it("fences every ending write once another runner has taken the claim", async () => {
      const { sessionId, claim } = await ending(T0, T0 + 2 * MIN);
      expect(
        await store.endingWrite(claim!, { jobCancelled: true }, { renewUntil: T0 + 3 * MIN }),
      ).toEqual({
        ok: true,
        value: "written",
      });
      const taken = await store.claimForRequest(sessionId, {
        now: T0 + 4 * MIN,
        until: T0 + 6 * MIN,
      });
      expect(taken.ok && taken.value.kind).toBe("claimed");
      expect(await store.endingWrite(claim!, { cancelAttempts: 1 }, {})).toEqual({
        ok: true,
        value: "fenced",
      });
      expect(
        await store.countOwnerAttempt(claim!, "bill-analysis", { now: T0, renewUntil: T0 }),
      ).toEqual({
        ok: true,
        value: "fenced",
      });
      expect(await store.deleteOwnEntries(claim!)).toEqual({ ok: true, value: "fenced" });
      const s = (await view(sessionId))?.session;
      expect(s?.ending?.jobCancelled).toBe(true);
      expect(s?.ending?.cancelAttempts).toBe(0);
    });

    it("writes ending progress, counts owner attempts and releases the claim", async () => {
      const { sessionId, claim } = await ending(T0, T0 + 2 * MIN);
      await store.endingWrite(
        claim!,
        {
          jobCancelled: true,
          consentedRecordStep: "not-needed",
          consentedRecordAttempts: 2,
          consentedRecordAttemptAt: T0 + S,
          cancelAttempts: 1,
          lastAttemptAt: T0 + S,
          nextAttemptAt: T0 + 2 * S,
        },
        { renewUntil: T0 + 3 * MIN },
      );
      expect(
        await store.countOwnerAttempt(claim!, "bill-analysis", {
          now: T0 + 2 * S,
          renewUntil: T0 + 4 * MIN,
        }),
      ).toEqual({
        ok: true,
        value: { attempts: 1 },
      });
      expect(
        await store.countOwnerAttempt(claim!, "bill-analysis", {
          now: T0 + 3 * S,
          renewUntil: T0 + 4 * MIN,
        }),
      ).toEqual({
        ok: true,
        value: { attempts: 2 },
      });
      let v = await view(sessionId);
      expect(v?.ownerAttempts).toEqual({ "bill-analysis": 2 });
      expect(v?.session.claimUntil).toBe(T0 + 4 * MIN);
      expect(v?.session.ending).toMatchObject({
        jobCancelled: true,
        consentedRecordStep: "not-needed",
        consentedRecordAttempts: 2,
        consentedRecordAttemptAt: T0 + S,
        cancelAttempts: 1,
        lastAttemptAt: T0 + 3 * S,
        nextAttemptAt: T0 + 2 * S,
      });
      await store.endingWrite(claim!, { nextAttemptAt: null }, { release: true });
      v = await view(sessionId);
      expect(v?.session.claimUntil).toBeUndefined();
      expect(v?.session.ending?.nextAttemptAt).toBeUndefined();
    });
  });

  describe("owners, alerts and the discard override", () => {
    it("appends a confirmed owner once, without the claim", async () => {
      const { sessionId } = await ending();
      const [a, b] = await Promise.all([
        store.confirmOwner(sessionId, "document-intake"),
        store.confirmOwner(sessionId, "document-intake"),
      ]);
      expect([a.ok, b.ok]).toEqual([true, true]);
      const c = await store.confirmOwner(sessionId, "bill-analysis");
      expect(c).toEqual({
        ok: true,
        value: { ownersConfirmed: ["document-intake", "bill-analysis"] },
      });
      expect(await store.confirmOwner(newId("SessionId"), "bill-analysis")).toEqual({
        ok: true,
        value: "missing",
      });
    });

    it("records each owner's alert and the cancel alert once per ending", async () => {
      const { sessionId } = await ending();
      const owner = await Promise.all([
        store.flagOwnerAlerted(sessionId, "case-processing"),
        store.flagOwnerAlerted(sessionId, "case-processing"),
      ]);
      expect(owner.map((r) => r.ok && r.value).sort()).toEqual([false, true]);
      expect(await store.flagOwnerAlerted(sessionId, "bill-analysis")).toEqual({
        ok: true,
        value: true,
      });
      expect(await store.flagCancelAlerted(sessionId)).toEqual({ ok: true, value: true });
      expect(await store.flagCancelAlerted(sessionId)).toEqual({ ok: true, value: false });
      expect((await view(sessionId))?.session.ending).toMatchObject({
        ownersAlerted: ["case-processing", "bill-analysis"],
        cancelAlerted: true,
      });
    });

    it("overrides the reason to discarded only while the record step is pending", async () => {
      const { sessionId, claim } = await ending(T0, T0 + 2 * MIN);
      expect(await store.requestDiscard(sessionId, T0 + S)).toEqual({
        ok: true,
        value: { kind: "overridden" },
      });
      const v = await view(sessionId);
      expect([v?.session.ending?.reason, v?.session.discardRequestedAt]).toEqual([
        "discarded",
        T0 + S,
      ]);
      await store.endingWrite(claim!, { consentedRecordStep: "stored" }, {});
      expect(await store.requestDiscard(sessionId, T0 + 2 * S)).toEqual({
        ok: true,
        value: "not-pending",
      });
      expect(await store.requestDiscard(await start(), T0)).toEqual({ ok: true, value: "active" });
      expect(await store.requestDiscard(newId("SessionId"), T0)).toEqual({
        ok: true,
        value: "missing",
      });
    });

    it("R-04: the override answers the record attempt time from the same write, not an earlier read", async () => {
      const { sessionId, claim } = await ending(T0, T0 + 2 * MIN);
      // Read before the override: no attempt yet.
      expect((await view(sessionId))?.session.ending?.consentedRecordAttemptAt).toBeUndefined();
      // The sweep counts an attempt between that read and the override.
      const counted = await store.countRecordAttempt(claim!, {
        now: T0 + 2 * S,
        renewUntil: T0 + 3 * MIN,
        maxAttempts: 4,
      });
      expect(counted).toEqual({ ok: true, value: { attempts: 1 } });
      expect(await store.requestDiscard(sessionId, T0 + 3 * S)).toEqual({
        ok: true,
        value: { kind: "overridden", consentedRecordAttemptAt: T0 + 2 * S },
      });
      // The override is not repeated with a new time.
      expect((await view(sessionId))?.session.discardRequestedAt).toBe(T0 + 3 * S);
    });

    it("counts a consented-record attempt only while no discard is asked and attempts are left", async () => {
      const { sessionId, claim } = await ending(T0, T0 + 2 * MIN);
      const count = (now: number) =>
        store.countRecordAttempt(claim!, { now, renewUntil: now + 2 * MIN, maxAttempts: 2 });
      expect(await count(T0 + S)).toEqual({ ok: true, value: { attempts: 1 } });
      expect(await count(T0 + 2 * S)).toEqual({ ok: true, value: { attempts: 2 } });
      expect(await count(T0 + 3 * S)).toEqual({ ok: true, value: "exhausted" });
      let v = await view(sessionId);
      expect(v?.session.ending).toMatchObject({
        consentedRecordAttempts: 2,
        consentedRecordAttemptAt: T0 + 2 * S,
        lastAttemptAt: T0 + 2 * S,
      });
      expect(v?.session.claimUntil).toBe(T0 + 2 * S + 2 * MIN);
      // A discard re-checked in the same write: no attempt is counted (W11 step 3; BR7.1).
      const other = await ending(T0, T0 + 2 * MIN);
      await store.requestDiscard(other.sessionId, T0 + S);
      expect(
        await store.countRecordAttempt(other.claim!, {
          now: T0 + 2 * S,
          renewUntil: T0 + 3 * MIN,
          maxAttempts: 4,
        }),
      ).toEqual({ ok: true, value: "discarded" });
      v = await view(other.sessionId);
      expect(v?.session.ending?.consentedRecordAttempts).toBe(0);
      // A moved claim is fenced.
      expect(
        await store.countRecordAttempt(
          { sessionId, token: claim!.token + 5 },
          { now: T0 + 4 * S, renewUntil: T0 + 3 * MIN, maxAttempts: 4 },
        ),
      ).toEqual({ ok: true, value: "fenced" });
    });

    it("deletes the session and everything of it under the claim", async () => {
      const { sessionId, claim } = await ending(T0, T0 + 2 * MIN);
      await store.countRate(sessionId, minuteStartOf(T0));
      expect(await store.deleteOwnEntries(claim!)).toEqual({ ok: true, value: "deleted" });
      expect(await view(sessionId)).toBeUndefined();
    });
  });

  describe("counters", () => {
    it("counts a session's calls per minute and answers SESSION_INVALID once it is gone", async () => {
      const { sessionId, claim } = await ending(T0, T0 + 2 * MIN);
      const minute = minuteStartOf(T0 + 30 * S);
      expect(await store.countRate(sessionId, minute)).toEqual({ ok: true, value: 1 });
      expect(await store.countRate(sessionId, minute)).toEqual({ ok: true, value: 2 });
      expect(await store.countRate(sessionId, minute + MIN)).toEqual({ ok: true, value: 1 });
      await store.deleteOwnEntries(claim!);
      const gone = await store.countRate(sessionId, minute);
      expect(gone.ok ? "" : gone.error.code).toBe("SESSION_INVALID");
    });

    it("adds calls and failures, and takes finished minutes once", async () => {
      await store.addCall(T0, false);
      await store.addCall(T0, true);
      await store.addCall(T0 + MIN, false);
      expect(await store.takeCalls(T0 + MIN)).toEqual({
        ok: true,
        value: [{ minuteStart: T0, calls: 2, failed: 1 }],
      });
      expect(await store.takeCalls(T0 + MIN)).toEqual({ ok: true, value: [] });
      expect(await store.takeCalls(T0 + 2 * MIN)).toEqual({
        ok: true,
        value: [{ minuteStart: T0 + MIN, calls: 1, failed: 0 }],
      });
    });

    it("sums starts over a window and removes old minutes", async () => {
      for (const minute of [0, 0, 5, 12]) await store.addStart(T0 + minute * MIN);
      expect(await store.sumStarts(T0 + 2 * MIN)).toEqual({ ok: true, value: 2 });
      expect(await store.sumStarts(T0)).toEqual({ ok: true, value: 4 });
      expect(await store.removeStartsBefore(T0 + 6 * MIN)).toEqual({ ok: true, value: 2 });
      expect(await store.sumStarts(T0)).toEqual({ ok: true, value: 1 });
    });

    it("lets an alert through once per gap", async () => {
      const due = (now: number) =>
        store.alertDue("alert.session-privacy.start-surge", { now, minGapMs: 10 * MIN });
      expect(await due(T0)).toEqual({ ok: true, value: true });
      expect(await due(T0 + 9 * MIN)).toEqual({ ok: true, value: false });
      expect(await due(T0 + 10 * MIN)).toEqual({ ok: true, value: true });
    });

    it("counts ACTIVE, ENDING and ENDING for an hour", async () => {
      await start();
      await start();
      await ending(T0 - 2 * 60 * MIN);
      await ending(T0);
      expect(await store.countSessions(T0 - 60 * MIN)).toEqual({
        ok: true,
        value: {
          active: 2,
          ending: 2,
          endingOverHour: 1,
          oldestNeverAttemptedSince: T0 - 2 * 60 * MIN,
        },
      });
    });

    it("leaves probe sessions out of ACTIVE and attempted endings out of the never-attempted age (Step 43)", async () => {
      await start(T0, true);
      await start();
      await ending(T0 - 3 * 60 * MIN, T0 + 2 * MIN); // claimed at the ENDING write: attempted
      expect(await store.countSessions(T0 - 60 * MIN)).toEqual({
        ok: true,
        value: { active: 1, ending: 1, endingOverHour: 1 },
      });
      await ending(T0 - 5 * MIN);
      const counts = await store.countSessions(T0 - 60 * MIN);
      expect(counts.ok && counts.value.oldestNeverAttemptedSince).toBe(T0 - 5 * MIN);
    });

    it("lists ENDING sessions of an hour or more, oldest first, with their attempt counts (Step 35)", async () => {
      await start(T0 - 3 * 60 * MIN); // ACTIVE: never listed
      const newer = await ending(T0 - 90 * MIN, T0 + 2 * MIN);
      const oldest = await ending(T0 - 2 * 60 * MIN);
      await ending(T0 - 10 * MIN); // ENDING, but not for an hour
      await store.countOwnerAttempt(newer.claim!, "findings-report", {
        now: T0,
        renewUntil: T0 + 2 * MIN,
      });
      await store.confirmOwner(newer.sessionId, "bill-analysis");
      const listed = await store.listStuckEndings({ endingSince: T0 - 60 * MIN, limit: 10 });
      if (!listed.ok) throw new Error(listed.error.code);
      expect(listed.value.map((s) => s.sessionId)).toEqual([oldest.sessionId, newer.sessionId]);
      expect(listed.value[1]).toMatchObject({
        ending: { reason: "idle", ownersConfirmed: ["bill-analysis"], cancelAttempts: 0 },
        ownerAttempts: { "findings-report": 1 },
      });
      expect(listed.value[0]!.ownerAttempts).toEqual({});
      const one = await store.listStuckEndings({ endingSince: T0 - 60 * MIN, limit: 1 });
      expect(one.ok && one.value.map((s) => s.sessionId)).toEqual([oldest.sessionId]);
    });
  });
}

function declared(at: number) {
  return {
    relationship: "spouse" as const,
    authorisedToShare: true,
    patientIsMinor: false,
    adultDeclaration: "patient-agrees" as const,
    complete: true,
    declaredAt: at,
  };
}
