// feedback-insights plan Step 10: session deletion and its 10 s budget on a fake clock (functional
// spec W4; NFR Design R-07; S14; NFR3.3, NFR3.5, NFR14.4, NFR14.5). Synthetic data only.
import type { SessionId } from "@/contracts/types/ids";
import {
  DELETION_DEADLINE_MS,
  GUARD_WAIT_UNTIL_MS,
  MARK_CLOSED_MS,
} from "@/units/feedback-insights/session/sessionDataDeleter";
import { SESSION_ROW_KEY } from "@/units/feedback-insights/session/sessionFeedbackStore";
import { caseWith, setup } from "../logicHarness";

const realClock = { now: () => Date.now() };

async function fill(t: ReturnType<typeof setup>, sessionId: SessionId, findingIds: string[]) {
  t.setCase(sessionId, caseWith("cashless"));
  await t.feedback.rateFinding({ sessionId, findingId: findingIds[0] as never, rating: "helpful" });
  await t.feedback.recordPlan({ sessionId, answer: "not-decided" });
  await t.insurance.addInsuranceInterest(sessionId);
  await t.limiter.check(sessionId);
  await t.sessions.token.putIfOpen(sessionId, SESSION_ROW_KEY, {
    sessionId,
    recordId: "AAAAAAAAAAAAAAAAAAAAAA",
  });
}

describe("deleteSessionData (W4)", () => {
  it("S14: deletes every row of the five entities, keeps the marker and the total, and repeats safely", async () => {
    const t = setup();
    const { sessionId, findingIds } = t.session();
    await fill(t, sessionId, findingIds);
    expect(t.store.rowCount(sessionId)).toBe(5);
    expect(await t.deleter.deleteSessionData(sessionId)).toEqual({
      ok: true,
      value: { deleted: true },
    });
    expect(t.store.rowCount(sessionId)).toBe(0);
    expect(t.store.closedAt(sessionId)).toBeDefined();
    expect(await t.records.insuranceTotal()).toEqual({ ok: true, value: 1 });
    expect(await t.deleter.deleteSessionData(sessionId)).toEqual({
      ok: true,
      value: { deleted: true },
    });
    expect(t.store.rowCount(sessionId)).toBe(0);
  });

  it("lists the five session-keyed entities", () => {
    const t = setup();
    expect([...t.deleter.listSessionKeyedEntities()].sort()).toEqual([
      "FeedbackRateCount",
      "FindingRating",
      "InterestClickFlag",
      "PlanAnswer",
      "RecordWriteToken",
    ]);
  });

  it("refuses a malformed session ID and answers a thrown fault as INTERNAL", async () => {
    const t = setup();
    expect((await t.deleter.deleteSessionData("x" as never)).ok).toBe(false);
    const { sessionId } = t.session(0);
    jest.spyOn(t.store, "deleteSession").mockRejectedValueOnce(new Error("boom"));
    const result = await t.deleter.deleteSessionData(sessionId);
    expect(result.ok ? "ok" : result.error.code).toBe("INTERNAL");
  });

  it("answers the store failure when deleteSession fails", async () => {
    const t = setup({
      sessionFault: (op) => (op === "deleteSession" ? "STORE_UNAVAILABLE" : undefined),
    });
    const { sessionId } = t.session(0);
    const result = await t.deleter.deleteSessionData(sessionId);
    expect(result.ok ? "ok" : result.error.code).toBe("STORE_UNAVAILABLE");
  });
});

describe("the deletion budget on a fake clock (R-07)", () => {
  beforeEach(() => jest.useFakeTimers({ now: Date.UTC(2026, 0, 1, 12) }));
  afterEach(() => jest.useRealTimers());

  it("uses 2 s, 5 s and 10 s", () => {
    expect([MARK_CLOSED_MS, GUARD_WAIT_UNTIL_MS, DELETION_DEADLINE_MS]).toEqual([
      2_000, 5_000, 10_000,
    ]);
  });

  it("a markClosed slower than 2 s fails and deletes nothing", async () => {
    const t = setup({
      clock: realClock,
      delay: (op) => new Promise((r) => setTimeout(r, op === "markClosed" ? 3_000 : 0)),
    });
    const { sessionId, findingIds } = t.session();
    const filling = fill(t, sessionId, findingIds);
    await jest.advanceTimersByTimeAsync(100);
    await filling;
    const start = Date.now();
    const pending = t.deleter.deleteSessionData(sessionId);
    await jest.advanceTimersByTimeAsync(MARK_CLOSED_MS);
    const result = await pending;
    expect(result.ok ? "ok" : result.error.code).toBe("STORE_UNAVAILABLE");
    expect(Date.now() - start).toBe(MARK_CLOSED_MS);
    expect(t.store.rowCount(sessionId)).toBe(5);
    expect(t.store.closedAt(sessionId)).toBeUndefined();
    expect(t.guard.isClosed(sessionId)).toBe(false);
  });

  it("waits for a write in flight that ends before 5 s, then deletes", async () => {
    const t = setup({ clock: realClock });
    const { sessionId } = t.session(0);
    expect(t.guard.beginWrite(sessionId).ok).toBe(true);
    setTimeout(() => t.guard.endWrite(sessionId), 1_000);
    const start = Date.now();
    let settled = false;
    const pending = t.deleter.deleteSessionData(sessionId).finally(() => (settled = true));
    await jest.advanceTimersByTimeAsync(999);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ ok: true, value: { deleted: true } });
    expect(Date.now() - start).toBe(1_000);
  });

  it("waits for a write in flight until 5 s and no longer; the late write is then refused", async () => {
    const t = setup({ clock: realClock });
    const { sessionId, findingIds } = t.session();
    expect(t.guard.beginWrite(sessionId).ok).toBe(true);
    const start = Date.now();
    const pending = t.deleter.deleteSessionData(sessionId);
    await jest.advanceTimersByTimeAsync(GUARD_WAIT_UNTIL_MS);
    expect(await pending).toEqual({ ok: true, value: { deleted: true } });
    expect(Date.now() - start).toBe(GUARD_WAIT_UNTIL_MS);
    const late = await t.sessions.ratings.putIfOpen(sessionId, findingIds[0], {
      sessionId,
      findingId: findingIds[0],
      rating: "helpful",
    });
    expect(late.ok ? "ok" : late.error.code).toBe("SESSION_INVALID");
    t.guard.endWrite(sessionId);
    expect(t.store.rowCount(sessionId)).toBe(0);
  });

  it("answers within 10 s when deleteSession is slow, as a failure that can be retried", async () => {
    let slow = true;
    const t = setup({
      clock: realClock,
      delay: (op) => new Promise((r) => setTimeout(r, slow && op === "deleteSession" ? 6_000 : 0)),
    });
    const { sessionId } = t.session(0);
    expect(t.guard.beginWrite(sessionId).ok).toBe(true);
    const start = Date.now();
    const pending = t.deleter.deleteSessionData(sessionId);
    await jest.advanceTimersByTimeAsync(DELETION_DEADLINE_MS);
    const result = await pending;
    expect(result.ok ? "ok" : result.error.code).toBe("STORE_UNAVAILABLE");
    expect(Date.now() - start).toBe(DELETION_DEADLINE_MS);
    slow = false;
    const retry = t.deleter.deleteSessionData(sessionId);
    // The store's zero-delay step after the wait runs on the next tick.
    await jest.advanceTimersByTimeAsync(GUARD_WAIT_UNTIL_MS + 1);
    expect(await retry).toEqual({ ok: true, value: { deleted: true } });
    t.guard.endWrite(sessionId);
  });
});
