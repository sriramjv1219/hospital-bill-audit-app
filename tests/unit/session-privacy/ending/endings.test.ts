// Step 24: the ending runner and the end requests (W3, W11 to W13; BR6.1 to BR6.6, BR7.1 to BR7.4;
// NFR Design R-02, R-14, R-15, R-16; Infrastructure Design R-02), with the in-memory store, Jest's
// fake clock as the deadline clock and stub owners that hang, fail or answer.
import type { SessionId } from "@/contracts/types/ids";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import { deletionList } from "@/contracts/server/registry/sessionKeyed";
import type { Claim, SessionStore } from "@/units/session-privacy/store/store";
import type { InMemorySessionStore } from "@/units/session-privacy/store/inMemoryStore";
import { codeOf, harness, settle, T0, type Harness } from "../service/harness";

let h: Harness;
afterEach(() => h.stop());

const view = async (sessionId: SessionId) => {
  const read = await h.memory.readSession(sessionId);
  if (!read.ok) throw new Error("read");
  return read.value;
};

/** Answers after `ms` of the fake clock. */
const after =
  <T>(ms: number, value: Result<T>) =>
  () =>
    new Promise<Result<T>>((resolve) => setTimeout(() => resolve(value), ms));

/** Takes the claim of an ENDING session as another runner would. */
async function holdClaim(sessionId: SessionId, reason: "finished" | "idle" = "idle") {
  const marked = await h.memory.markEnding(sessionId, {
    reason,
    now: Date.now(),
    claimUntil: Date.now() + 120_000,
  });
  if (!marked.ok || marked.value.kind !== "marked" || !marked.value.claim) throw new Error("mark");
  return marked.value.claim;
}

/** A store whose `method` never answers. */
const hanging =
  (method: keyof SessionStore) =>
  (store: InMemorySessionStore): SessionStore =>
    new Proxy(store, {
      get(target, key, receiver) {
        const real = Reflect.get(target, key, receiver) as unknown;
        return key === method ? () => new Promise(() => undefined) : real;
      },
    });

/**
 * A store whose `readSession` takes 5 s of the fake clock once `from()` is reached, as a store that
 * slows down near the answer time (review-01 R-05).
 */
const slowReadsFrom =
  (from: () => number) =>
  (store: InMemorySessionStore): SessionStore =>
    new Proxy(store, {
      get(target, key, receiver) {
        const real = Reflect.get(target, key, receiver) as unknown;
        if (key !== "readSession" || typeof real !== "function") return real;
        return async (...args: unknown[]) => {
          if (Date.now() >= from()) await new Promise((resolve) => setTimeout(resolve, 5_000));
          return (real as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });

describe("the end requests", () => {
  it("Discard cancels the job first, then every owner, then the own entries", async () => {
    h = harness();
    const sessionId = await h.ready();
    const order: string[] = [];
    h.stubs.cancel.behaviour = async () => (order.push("cancel"), ok(undefined));
    for (const owner of deletionList()) {
      h.stubs.owners[owner].behaviour = async () => (order.push(owner), ok({ deleted: true }));
    }
    const answer = await settle(h, h.unit.service.discardEverything(sessionId));
    expect(answer.ok && answer.value).toEqual({ deletionStarted: true, deletionConfirmed: true });
    expect(order[0]).toBe("cancel");
    expect(order.slice(1).sort()).toEqual([...deletionList()].sort());
    expect(await view(sessionId)).toBeUndefined();
    expect(h.events()).toEqual(expect.arrayContaining(["session.ending", "session.ended"]));
  });

  it("answers 503 (STORE_UNAVAILABLE) by 10 s when the ENDING write hangs, the session still ACTIVE", async () => {
    h = harness({ wrap: hanging("markEnding") });
    const sessionId = await h.ready();
    const started = Date.now();
    const answer = await settle(h, h.unit.service.discardEverything(sessionId));
    expect(codeOf(answer)).toBe("STORE_UNAVAILABLE");
    expect(Date.now() - started).toBeLessThanOrEqual(10_050);
    expect((await view(sessionId))?.session.state).toBe("ACTIVE");
    expect(h.stubs.cancel.calls).toBe(0);
  });

  it("answers deleted false by 10 s when one owner hangs, with deletion-pending", async () => {
    h = harness();
    const sessionId = await h.ready();
    h.stubs.owners["findings-report"].behaviour = "hang";
    const started = Date.now();
    const answer = await settle(h, h.unit.service.discardEverything(sessionId));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(false);
    expect(Date.now() - started).toBeLessThanOrEqual(10_000);
    expect(h.alerts()).toContain("alert.session-privacy.deletion-pending");
    const ending = (await view(sessionId))?.session.ending;
    expect(ending?.ownersConfirmed).not.toContain("findings-report");
    expect(ending?.ownersConfirmed).toHaveLength(deletionList().length - 1);
  });

  it("'Start a new check' with a hanging owner gives a new session by 10 s, previousDeleted false", async () => {
    h = harness();
    const old = await h.ready();
    h.stubs.owners["bill-analysis"].behaviour = "hang";
    const started = Date.now();
    const answer = await settle(
      h,
      h.unit.service.startSession({ cookieValue: old, replaceExisting: true }),
    );
    if (!answer.ok) throw new Error(answer.error.code);
    expect(answer.value).toMatchObject({ isNew: true, previousDeleted: false });
    expect(answer.value.sessionId).not.toBe(old);
    expect(Date.now() - started).toBeLessThanOrEqual(10_000);
    expect((await view(old))?.session.ending?.reason).toBe("discarded");
    expect((await view(answer.value.sessionId))?.session.state).toBe("ACTIVE");
  });

  it("'Start a new check' ends the old session as discarded and answers previousDeleted true (BR7.3)", async () => {
    h = harness();
    const old = await h.ready();
    const answer = await settle(
      h,
      h.unit.service.startSession({ cookieValue: old, replaceExisting: true }),
    );
    expect(answer.ok && answer.value.previousDeleted).toBe(true);
    expect(await view(old)).toBeUndefined();
  });

  it("a retried 'I'm done' answers with the current state", async () => {
    h = harness();
    const sessionId = await h.ready();
    h.stubs.owners["case-processing"].behaviour = "hang";
    const first = await settle(h, h.unit.service.endSession({ sessionId, reason: "finished" }));
    expect(first.ok && first.value.deletionConfirmed).toBe(false);
    h.stubs.owners["case-processing"].behaviour = "ok";
    await h.advance(20_000);
    const retry = await settle(h, h.unit.service.endSession({ sessionId, reason: "finished" }));
    expect(retry.ok && retry.value).toEqual({ ending: true, deletionConfirmed: true });
  });

  it("'I'm done' on a session already gone answers deleted true", async () => {
    h = harness();
    const sessionId = await h.ready();
    await settle(h, h.unit.service.endSession({ sessionId, reason: "finished" }));
    const again = await settle(h, h.unit.service.endSession({ sessionId, reason: "finished" }));
    expect(again.ok && again.value.deletionConfirmed).toBe(true);
    expect(h.alerts()).not.toContain("alert.session-privacy.deletion-pending");
  });

  it("a Discard while another runner holds the claim makes no attempt and answers truthfully", async () => {
    h = harness();
    const sessionId = await h.ready();
    await holdClaim(sessionId);
    const answer = await settle(h, h.unit.service.discardEverything(sessionId));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(false);
    expect(h.stubs.cancel.calls).toBe(0);
    for (const owner of deletionList()) expect(h.stubs.owners[owner].calls).toBe(0);
    expect((await view(sessionId))?.session.ending?.reason).toBe("discarded");
    expect((await view(sessionId))?.session.discardRequestedAt).toBeDefined();
  });

  it("R-15: the row gone during the wait answers deleted true with no alert", async () => {
    h = harness();
    const sessionId = await h.ready();
    const claim = await holdClaim(sessionId);
    const pending = h.unit.service.discardEverything(sessionId);
    await h.advance(1_000);
    await h.memory.deleteOwnEntries(claim);
    const answer = await settle(h, pending);
    expect(answer.ok && answer.value.deletionConfirmed).toBe(true);
    expect(h.alerts()).toEqual([]);
  });

  it("R-15: the row gone before the override write answers deleted true with no alert", async () => {
    const held: { claim?: Claim } = {};
    h = harness({
      wrap: (store) =>
        new Proxy(store, {
          get(target, key, receiver) {
            const real = Reflect.get(target, key, receiver) as unknown;
            if (key !== "requestDiscard" || typeof real !== "function") return real;
            return async (...args: unknown[]) => {
              if (held.claim) await target.deleteOwnEntries(held.claim);
              return (real as (...a: unknown[]) => unknown).apply(target, args);
            };
          },
        }),
    });
    const sessionId = await h.ready();
    held.claim = await holdClaim(sessionId);
    const answer = await settle(h, h.unit.service.discardEverything(sessionId));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(true);
    expect(h.alerts()).toEqual([]);
  });

  it("R-04: a record attempt counted between the read and the override closes feedback-insights at once", async () => {
    const held: { claim?: Claim } = {};
    h = harness({
      wrap: (store) =>
        new Proxy(store, {
          get(target, key, receiver) {
            const real = Reflect.get(target, key, receiver) as unknown;
            if (key !== "requestDiscard" || typeof real !== "function") return real;
            return async (...args: unknown[]) => {
              // The sweep's runner counts its record attempt after the request read the row.
              if (held.claim) {
                const counted = await target.countRecordAttempt(held.claim, {
                  now: Date.now(),
                  renewUntil: Date.now() + 120_000,
                  maxAttempts: 4,
                });
                expect(counted).toEqual({ ok: true, value: { attempts: 1 } });
              }
              return (real as (...a: unknown[]) => unknown).apply(target, args);
            };
          },
        }),
    });
    const sessionId = await h.ready();
    await h.unit.service.recordStorageConsent({ sessionId, keep: true });
    held.claim = await holdClaim(sessionId, "finished");
    const answer = await settle(h, h.unit.service.discardEverything(sessionId));
    expect(answer.ok).toBe(true);
    // feedback-insights was asked to close at once, and its confirmation was appended.
    expect(h.stubs.owners["feedback-insights"].calls).toBe(1);
    const ending = (await view(sessionId))?.session.ending;
    expect(ending?.reason).toBe("discarded");
    expect(ending?.ownersConfirmed).toContain("feedback-insights");
    // The request made no other attempt: the claim is another runner's.
    expect(h.stubs.cancel.calls).toBe(0);
  });

  it("R-04: without a counted attempt the override asks feedback-insights nothing", async () => {
    h = harness();
    const sessionId = await h.ready();
    await h.unit.service.recordStorageConsent({ sessionId, keep: true });
    await holdClaim(sessionId, "finished");
    await settle(h, h.unit.service.discardEverything(sessionId));
    expect(h.stubs.owners["feedback-insights"].calls).toBe(0);
  });

  it("R-05: with the claim, a slow last read still answers deleted false within the 10 s deadline", async () => {
    let startedAt = Number.POSITIVE_INFINITY;
    h = harness({ wrap: slowReadsFrom(() => startedAt + 9_000) });
    const sessionId = await h.ready();
    h.stubs.owners["findings-report"].behaviour = "hang";
    startedAt = Date.now();
    const answer = await settle(h, h.unit.service.discardEverything(sessionId));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(false);
    expect(Date.now() - startedAt).toBeLessThanOrEqual(10_000);
    expect(h.alerts()).toContain("alert.session-privacy.deletion-pending");
  });

  it("R-05: waiting for another runner, a slow read still answers deleted false within 10 s", async () => {
    let startedAt = Number.POSITIVE_INFINITY;
    h = harness({ wrap: slowReadsFrom(() => startedAt + 9_000) });
    const sessionId = await h.ready();
    await holdClaim(sessionId, "finished");
    startedAt = Date.now();
    const answer = await settle(h, h.unit.service.endSession({ sessionId, reason: "finished" }));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(false);
    expect(Date.now() - startedAt).toBeLessThanOrEqual(10_000);
  });

  it("R-16: a family request claims a backing-off session nobody holds", async () => {
    h = harness();
    const sessionId = await h.ready();
    const claim = await holdClaim(sessionId, "finished");
    await h.memory.endingWrite(claim, { nextAttemptAt: Date.now() + 60_000 }, { release: true });
    const answer = await settle(h, h.unit.service.discardEverything(sessionId));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(true);
    expect(h.stubs.cancel.calls).toBe(1);
  });

  it("R-16: a failed cancel sets next_attempt_at 1 s on and releases the claim before any owner", async () => {
    h = harness();
    const sessionId = await h.ready();
    h.stubs.cancel.behaviour = "fail";
    const answer = await settle(h, h.unit.service.discardEverything(sessionId));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(false);
    const session = (await view(sessionId))?.session;
    expect(session?.ending?.cancelAttempts).toBe(1);
    expect(session?.ending?.nextAttemptAt).toBe((session?.ending?.lastAttemptAt ?? 0) + 1_000);
    expect(session?.claimUntil).toBeUndefined();
    for (const owner of deletionList()) expect(h.stubs.owners[owner].calls).toBe(0);
    expect(h.alerts()).toContain("alert.job-cancel-failed");
  });

  it("R-16 and R-14: after the 6th owner attempt next_attempt_at is 60 s on; two runners alert once", async () => {
    h = harness();
    const sessionId = await h.ready();
    h.stubs.owners["findings-report"].behaviour = "fail";
    h.stubs.cancel.behaviour = "fail";
    const runner = h.unit.runner;
    const open = { startBy: Number.POSITIVE_INFINITY, limitBy: Number.POSITIVE_INFINITY };
    const first = await holdClaim(sessionId, "finished");
    await settle(h, runner.run(first, open));
    const second = await h.memory.claimForRequest(sessionId, {
      now: Date.now(),
      until: Date.now() + 120_000,
    });
    if (!second.ok || second.value.kind !== "claimed") throw new Error("claim");
    await settle(h, runner.run(second.value.claim, open));
    expect(h.alerts().filter((a) => a === "alert.job-cancel-failed")).toHaveLength(1);
    // The cancel now succeeds; the failing owner reaches its 6th attempt, then a 7th next run.
    h.stubs.cancel.behaviour = "ok";
    for (let run = 0; run < 2; run += 1) {
      const claimed = await h.memory.claimForRequest(sessionId, {
        now: Date.now(),
        until: Date.now() + 120_000,
      });
      if (!claimed.ok || claimed.value.kind !== "claimed") throw new Error("claim");
      await settle(h, runner.run(claimed.value.claim, open), 120_000);
    }
    const stored = await view(sessionId);
    expect(stored?.ownerAttempts["findings-report"]).toBe(7);
    expect(stored?.session.ending?.nextAttemptAt).toBe(
      (stored?.session.ending?.lastAttemptAt ?? Date.now()) + 60_000,
    );
    expect(h.alerts().filter((a) => a === "alert.owner-delete-failed")).toHaveLength(1);
    expect(h.alerts().filter((a) => a === "alert.job-cancel-failed")).toHaveLength(1);
  });

  it("after the answer the claim is held while an attempt started at 9 s runs to its limit", async () => {
    h = harness({ after: { mode: "unavailable" } });
    const sessionId = await h.ready();
    await h.unit.service.recordStorageConsent({ sessionId, keep: true });
    h.stubs.cancel.behaviour = after(4_000, ok(undefined));
    h.stubs.storeRecord.behaviour = after(5_000, ok({ stored: true as const }));
    h.stubs.owners["feedback-insights"].behaviour = "hang";
    const answer = await settle(h, h.unit.service.endSession({ sessionId, reason: "finished" }));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(false);
    expect(Date.now()).toBeLessThanOrEqual(T0 + 9_550);
    expect((await view(sessionId))?.session.claimUntil).toBeGreaterThan(Date.now());
    await h.advance(5_000);
    expect((await view(sessionId))?.session.claimUntil).toBeGreaterThan(Date.now());
    await h.advance(6_000);
    const later = await view(sessionId);
    expect(later?.ownerAttempts["feedback-insights"]).toBe(1);
    expect(later?.session.claimUntil).toBeUndefined();
    expect(later?.session.ending?.nextAttemptAt).toBeDefined();
  });

  it("Infrastructure Design R-02: available mode hands the in-flight attempts to after()", async () => {
    const scheduled: Array<() => unknown> = [];
    h = harness({ after: { mode: "available", schedule: (task) => void scheduled.push(task) } });
    const sessionId = await h.ready();
    h.stubs.owners["document-intake"].behaviour = "hang";
    const answer = await settle(h, h.unit.service.discardEverything(sessionId));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(false);
    expect(scheduled).toHaveLength(1);
    const finished = scheduled[0]!();
    await h.advance(11_000);
    await finished;
    expect((await view(sessionId))?.session.claimUntil).toBeUndefined();
  });

  it("Infrastructure Design R-02: unavailable mode never calls after(); the attempt is detached and the claim left to expire", async () => {
    const scheduled: Array<() => unknown> = [];
    h = harness({ after: { mode: "unavailable", schedule: (task) => void scheduled.push(task) } });
    const sessionId = await h.ready();
    h.stubs.owners["document-intake"].behaviour = "hang";
    const started = Date.now();
    const answer = await settle(h, h.unit.service.discardEverything(sessionId));
    expect(answer.ok).toBe(true);
    expect(Date.now() - started).toBeLessThanOrEqual(10_000);
    expect(scheduled).toHaveLength(0);
    const claimUntil = (await view(sessionId))?.session.claimUntil;
    expect(claimUntil).toBeGreaterThan(Date.now());
    expect(claimUntil).toBeLessThanOrEqual(started + 120_000 + 10_000);
  });

  it("a runner whose claim was taken over stops at once (fenced)", async () => {
    h = harness();
    const sessionId = await h.ready();
    const stale = await holdClaim(sessionId, "finished");
    h.jump(121_000);
    const fresh = await h.memory.claimForRequest(sessionId, {
      now: Date.now(),
      until: Date.now() + 120_000,
    });
    expect(fresh.ok && fresh.value.kind).toBe("claimed");
    const outcome = await settle(
      h,
      h.unit.runner.run(stale, { startBy: Infinity, limitBy: Infinity }),
    );
    expect(outcome.stop).toBe("fenced");
    expect(h.stubs.cancel.calls).toBe(1);
    for (const owner of deletionList()) expect(h.stubs.owners[owner].calls).toBe(0);
  });

  it("an attempt does not start when its full limit does not fit the window", async () => {
    h = harness();
    const sessionId = await h.ready();
    const claim = await holdClaim(sessionId, "finished");
    const outcome = await settle(
      h,
      h.unit.runner.run(claim, { startBy: Date.now() + 60_000, limitBy: Date.now() + 4_000 }),
    );
    expect(outcome.stop).toBe("window");
    expect(h.stubs.cancel.calls).toBe(0);
    expect((await view(sessionId))?.session.claimUntil).toBeUndefined();
  });

  it("a store failure on the first read releases the claim and stops", async () => {
    let down = false;
    h = harness({
      fault: (op) => (down && op === "readSession" ? "STORE_UNAVAILABLE" : undefined),
    });
    const sessionId = await h.ready();
    const claim = await holdClaim(sessionId, "finished");
    down = true;
    const outcome = await settle(
      h,
      h.unit.runner.run(claim, { startBy: Infinity, limitBy: Infinity }),
    );
    down = false;
    expect(outcome).toEqual({ stop: "store", deleted: false });
    expect((await view(sessionId))?.session.claimUntil).toBeUndefined();
  });

  it("refuses a malformed ID and an unknown field", async () => {
    h = harness();
    expect(codeOf(await h.unit.service.discardEverything("bad" as SessionId))).toBe(
      "VALIDATION_FAILED",
    );
    const raw = { sessionId: "bad", reason: "finished", x: 1 } as unknown as Parameters<
      typeof h.unit.service.endSession
    >[0];
    expect(codeOf(await h.unit.service.endSession(raw))).toBe("VALIDATION_FAILED");
  });

  it("a cancel that fails with a code is not confused with success", async () => {
    h = harness();
    const sessionId = await h.ready();
    h.stubs.cancel.behaviour = async () => fail("INTERNAL", "boom");
    const answer = await settle(h, h.unit.service.endSession({ sessionId, reason: "finished" }));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(false);
    expect((await view(sessionId))?.session.ending?.jobCancelled).toBe(false);
  });
});
