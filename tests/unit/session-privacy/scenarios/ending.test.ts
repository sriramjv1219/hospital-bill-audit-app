// Step 24: the ending scenarios of functional-spec section 13 (S15 to S19, S21, S23 to S25). The
// sweep's part of S16 and S25 (Step 33) is stood in for by the ending runner it will call.
import type { SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { deletionList } from "@/contracts/server/registry/sessionKeyed";
import { codeOf, harness, settle, type Harness } from "../service/harness";

const MIN = 60_000;
const OPEN = { startBy: Number.POSITIVE_INFINITY, limitBy: Number.POSITIVE_INFINITY };
let h: Harness;
afterEach(() => h.stop());

const view = async (sessionId: SessionId) => {
  const read = await h.memory.readSession(sessionId);
  if (!read.ok) throw new Error("read");
  return read.value;
};

const claimNow = async (sessionId: SessionId) => {
  const claimed = await h.memory.claimForRequest(sessionId, {
    now: Date.now(),
    until: Date.now() + 120_000,
  });
  if (!claimed.ok || claimed.value.kind !== "claimed") throw new Error("claim");
  return claimed.value.claim;
};

describe("ending scenarios", () => {
  it("S15: Discard while the checks run cancels the job before any owner, stores nothing, all confirm", async () => {
    h = harness();
    const sessionId = await h.ready();
    await h.unit.service.recordStorageConsent({ sessionId, keep: true });
    const order: string[] = [];
    h.stubs.cancel.behaviour = async () => (order.push("cancel"), ok(undefined));
    for (const owner of deletionList()) {
      h.stubs.owners[owner].behaviour = async () => (order.push(owner), ok({ deleted: true }));
    }
    const started = Date.now();
    const answer = await settle(h, h.unit.service.discardEverything(sessionId));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(true);
    expect(Date.now() - started).toBeLessThanOrEqual(2_000);
    expect(order[0]).toBe("cancel");
    expect(h.stubs.storeRecord.calls).toBe(0);
    expect(await view(sessionId)).toBeUndefined();
  });

  it("S16: findings-report down: deleted false at 10 s, deletion-pending, owner alert after 6 attempts", async () => {
    h = harness();
    const sessionId = await h.ready();
    h.stubs.owners["findings-report"].behaviour = "fail";
    const answer = await settle(h, h.unit.service.discardEverything(sessionId));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(false);
    expect(h.alerts()).toContain("alert.session-privacy.deletion-pending");
    expect(h.alerts()).not.toContain("alert.owner-delete-failed");
    await h.advance(30_000);
    await settle(h, h.unit.runner.run(await claimNow(sessionId), OPEN), 120_000);
    expect((await view(sessionId))?.ownerAttempts["findings-report"]).toBe(6);
    expect(h.alerts().filter((a) => a === "alert.owner-delete-failed")).toHaveLength(1);
    // The store is back: the next run confirms and the session is gone.
    h.stubs.owners["findings-report"].behaviour = "ok";
    await h.advance(60_000);
    const last = await settle(h, h.unit.runner.run(await claimNow(sessionId), OPEN));
    expect(last).toEqual({ stop: "deleted", deleted: true });
  });

  it("S17: 'Yes, keep it', 35 minutes away, then Discard: ended as discarded, no record", async () => {
    h = harness();
    const sessionId = await h.ready();
    await h.unit.service.recordStorageConsent({ sessionId, keep: true });
    h.jump(35 * MIN);
    const resolved = await h.unit.service.resolveSession({
      cookieValue: sessionId,
      purpose: "discard",
    });
    expect(resolved.ok).toBe(true);
    const answer = await settle(h, h.unit.service.discardEverything(sessionId));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(true);
    expect(h.stubs.storeRecord.calls).toBe(0);
    expect(
      h.logs.lines().some((l) => l.event === "session.ending" && l.reason === "discarded"),
    ).toBe(true);
  });

  it("S18: the sweep marked her idle; a Discard before the store attempt makes the step not-needed", async () => {
    h = harness();
    const sessionId = await h.ready();
    await h.unit.service.recordStorageConsent({ sessionId, keep: true });
    await h.memory.markEnding(sessionId, { reason: "idle", now: Date.now() });
    const answer = await settle(h, h.unit.service.discardEverything(sessionId));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(true);
    expect(h.stubs.storeRecord.calls).toBe(0);
    expect(h.events()).toContain("session.discard-override");
  });

  it("S19: a Discard while the store attempt is in flight asks feedback-insights to delete at once", async () => {
    h = harness();
    const sessionId = await h.ready();
    await h.unit.service.recordStorageConsent({ sessionId, keep: true });
    await h.memory.markEnding(sessionId, { reason: "idle", now: Date.now() });
    h.stubs.storeRecord.behaviour = "hang";
    const sweepRun = h.unit.runner.run(await claimNow(sessionId), OPEN);
    await h.advance(1_000);
    expect(h.stubs.storeRecord.calls).toBe(1);
    expect(h.stubs.owners["feedback-insights"].calls).toBe(0);
    const discard = h.unit.service.discardEverything(sessionId);
    await h.advance(100);
    expect(h.stubs.owners["feedback-insights"].calls).toBe(1);
    expect((await view(sessionId))?.session.ending?.ownersConfirmed).toContain("feedback-insights");
    expect((await view(sessionId))?.session.ending?.reason).toBe("discarded");
    await settle(h, discard);
    await settle(h, sweepRun, 120_000);
  });

  it("S21: 'Yes, keep it' then 'I'm done'; the record store fails 4 times: dropped, deletion goes ahead", async () => {
    h = harness();
    const sessionId = await h.ready();
    await h.unit.service.recordStorageConsent({ sessionId, keep: true });
    h.stubs.storeRecord.behaviour = "fail";
    const answer = await settle(h, h.unit.service.endSession({ sessionId, reason: "finished" }));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(true);
    expect(h.stubs.storeRecord.calls).toBe(4);
    expect(h.alerts()).toContain("alert.consented-record-dropped");
    expect(await view(sessionId)).toBeUndefined();
  });

  it("S23: two tabs; tab B discards; tab A's next request is SESSION_INVALID", async () => {
    h = harness();
    const sessionId = await h.ready();
    await settle(h, h.unit.service.discardEverything(sessionId));
    expect(codeOf(await h.unit.service.resolveSession({ cookieValue: sessionId }))).toBe(
      "SESSION_INVALID",
    );
    expect(codeOf(await h.unit.service.touchActivity(sessionId))).toBe("SESSION_INVALID");
  });

  it("S24: 'Start a new check' ends the old session as discarded; new session; previousDeleted true", async () => {
    h = harness();
    const old = await h.ready();
    await h.unit.service.recordStorageConsent({ sessionId: old, keep: true });
    const answer = await settle(
      h,
      h.unit.service.startSession({ cookieValue: old, replaceExisting: true }),
    );
    if (!answer.ok) throw new Error(answer.error.code);
    expect(answer.value).toMatchObject({ isNew: true, previousDeleted: true });
    expect(h.stubs.storeRecord.calls).toBe(0);
    expect(await view(old)).toBeUndefined();
  });

  it("S25: a worker stopped after counting the 2nd attempt; after the claim expires only attempts 3 and 4 run", async () => {
    h = harness();
    const sessionId = await h.ready();
    await h.unit.service.recordStorageConsent({ sessionId, keep: true });
    const marked = await h.memory.markEnding(sessionId, {
      reason: "finished",
      now: Date.now(),
      claimUntil: Date.now() + 120_000,
    });
    if (!marked.ok || marked.value.kind !== "marked" || !marked.value.claim) throw new Error("x");
    const dead = marked.value.claim;
    await h.memory.endingWrite(dead, { jobCancelled: true }, { renewUntil: Date.now() + 120_000 });
    for (let i = 0; i < 2; i += 1) {
      await h.memory.countRecordAttempt(dead, {
        now: Date.now(),
        renewUntil: Date.now() + 120_000,
        maxAttempts: 4,
      });
    }
    // The worker stops here. Until the claim expires nobody else may run it.
    const early = await h.memory.claimForRequest(sessionId, {
      now: Date.now(),
      until: Date.now() + 120_000,
    });
    expect(early.ok && early.value.kind).toBe("held");
    h.jump(121_000);
    h.stubs.storeRecord.behaviour = "fail";
    await settle(h, h.unit.runner.run(await claimNow(sessionId), OPEN), 120_000);
    expect(h.stubs.storeRecord.calls).toBe(2);
    expect(h.alerts()).toContain("alert.consented-record-dropped");
    expect(await view(sessionId)).toBeUndefined();
  });
});
