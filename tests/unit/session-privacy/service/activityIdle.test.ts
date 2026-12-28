// Step 21: `touchActivity` and `idleStatus` (W8, W9; BR5.1 to BR5.6; CN-SP9, CN-SP10).
import type { SessionId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import { codeOf, harness, settle, T0, type Harness } from "./harness";

const MIN = 60_000;
let h: Harness;
afterEach(() => h.stop());

const session = async (sessionId: SessionId) => {
  const view = await h.memory.readSession(sessionId);
  if (!view.ok || !view.value) throw new Error("read");
  return view.value.session;
};

describe("touchActivity", () => {
  it("moves the last activity to now", async () => {
    h = harness();
    const sessionId = await h.start();
    h.jump(10 * MIN);
    expect((await h.unit.service.touchActivity(sessionId)).ok).toBe(true);
    expect((await session(sessionId)).lastActivityAt).toBe(T0 + 10 * MIN);
  });

  it("clears the warning time and the sweep's skip mark", async () => {
    h = harness();
    const sessionId = await h.start();
    h.jump(26 * MIN);
    await h.unit.service.idleStatus(sessionId);
    await h.memory.markIdleSkipped(sessionId, Date.now());
    expect((await session(sessionId)).idleWarningShownAt).toBeDefined();
    await h.unit.service.touchActivity(sessionId);
    const after = await session(sessionId);
    expect(after.idleWarningShownAt).toBeUndefined();
    expect(after.idleSkippedAt).toBeUndefined();
  });

  it("answers SESSION_INVALID for an ENDING or unknown session", async () => {
    h = harness();
    const sessionId = await h.start();
    await h.memory.markEnding(sessionId, { reason: "finished", now: Date.now() });
    expect(codeOf(await h.unit.service.touchActivity(sessionId))).toBe("SESSION_INVALID");
    expect(codeOf(await h.unit.service.touchActivity(newId("SessionId")))).toBe("SESSION_INVALID");
  });

  it("answers STORE_UNAVAILABLE on a store failure", async () => {
    h = harness({ fault: (op) => (op === "familyWrite" ? "STORE_UNAVAILABLE" : undefined) });
    const sessionId = await h.start();
    expect(codeOf(await h.unit.service.touchActivity(sessionId))).toBe("STORE_UNAVAILABLE");
  });

  it("keeps a session alive past 30 minutes when touched each minute (S11 shape)", async () => {
    h = harness();
    const sessionId = await h.start();
    for (let minute = 0; minute < 40; minute += 1) {
      h.jump(MIN);
      await h.unit.service.touchActivity(sessionId);
    }
    expect((await h.unit.service.resolveSession({ cookieValue: sessionId })).ok).toBe(true);
  });
});

describe("idleStatus", () => {
  it("answers the idle seconds with no warning before 25 minutes", async () => {
    h = harness();
    const sessionId = await h.start();
    h.jump(10 * MIN);
    const status = await h.unit.service.idleStatus(sessionId);
    expect(status.ok && status.value).toEqual({ idleSeconds: 600, warn: false, paused: false });
  });

  it("warns from 1,500 s, never at 1,499 s (BR5.4)", async () => {
    h = harness();
    const sessionId = await h.start();
    h.jump(1_499_000);
    const before = await h.unit.service.idleStatus(sessionId);
    expect(before.ok && before.value.warn).toBe(false);
    h.jump(1_000);
    const at = await h.unit.service.idleStatus(sessionId);
    expect(at.ok && at.value.warn).toBe(true);
  });

  it("records the first warning time once, without touching activity", async () => {
    h = harness();
    const sessionId = await h.start();
    h.jump(26 * MIN);
    await h.unit.service.idleStatus(sessionId);
    const first = await session(sessionId);
    expect(first.idleWarningShownAt).toBe(T0 + 26 * MIN);
    expect(first.lastActivityAt).toBe(T0);
    h.jump(MIN);
    await h.unit.service.idleStatus(sessionId);
    expect((await session(sessionId)).idleWarningShownAt).toBe(T0 + 26 * MIN);
    expect(h.events().filter((e) => e === "session.idle-warning")).toHaveLength(1);
  });

  it("is paused while the report is being prepared", async () => {
    h = harness();
    const sessionId = await h.start();
    h.stubs.preparation.behaviour = async () => ({ ok: true, value: { preparing: true } });
    h.jump(28 * MIN);
    const status = await h.unit.service.idleStatus(sessionId);
    expect(status.ok && status.value).toEqual({ idleSeconds: 0, warn: false, paused: true });
    expect((await session(sessionId)).idleWarningShownAt).toBeUndefined();
  });

  it("is paused while case-processing cannot say (BR5.6)", async () => {
    h = harness();
    const sessionId = await h.start();
    h.stubs.preparation.behaviour = "fail";
    h.jump(28 * MIN);
    const status = await h.unit.service.idleStatus(sessionId);
    expect(status.ok && status.value.paused).toBe(true);
  });

  it("is paused when preparationStatus hangs, answering within its 2 s cap", async () => {
    h = harness();
    const sessionId = await h.start();
    h.stubs.preparation.behaviour = "hang";
    const status = await settle(h, h.unit.service.idleStatus(sessionId));
    expect(status.ok && status.value.paused).toBe(true);
  });

  it("counts from the end of preparation", async () => {
    h = harness();
    const sessionId = await h.start();
    h.stubs.preparation.behaviour = async () => ({
      ok: true,
      value: { preparing: false, preparationEndedAt: new Date(T0 + 12 * MIN).toISOString() },
    });
    h.jump(37 * MIN);
    const status = await h.unit.service.idleStatus(sessionId);
    expect(status.ok && status.value).toEqual({ idleSeconds: 1500, warn: true, paused: false });
  });

  it("is not activity", async () => {
    h = harness();
    const sessionId = await h.start();
    h.jump(5 * MIN);
    await h.unit.service.idleStatus(sessionId);
    expect((await session(sessionId)).lastActivityAt).toBe(T0);
  });

  it("answers SESSION_INVALID for an ENDING session, and the store's code on a failure", async () => {
    h = harness();
    const sessionId = await h.start();
    await h.memory.markEnding(sessionId, { reason: "idle", now: Date.now() });
    expect(codeOf(await h.unit.service.idleStatus(sessionId))).toBe("SESSION_INVALID");
    const failing = harness({
      fault: (op) => (op === "readSession" ? "STORE_UNAVAILABLE" : undefined),
    });
    h.stop();
    h = failing;
    expect(codeOf(await h.unit.service.idleStatus(newId("SessionId")))).toBe("STORE_UNAVAILABLE");
  });

  it("still answers the status when the warning time cannot be written", async () => {
    h = harness({ fault: (op) => (op === "familyWrite" ? "STORE_UNAVAILABLE" : undefined) });
    const sessionId = await h.start();
    h.jump(26 * MIN);
    const status = await h.unit.service.idleStatus(sessionId);
    expect(status.ok && status.value.warn).toBe(true);
    expect(h.events()).not.toContain("session.idle-warning");
  });
});
