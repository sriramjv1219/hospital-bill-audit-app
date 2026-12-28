// Step 21: `startSession` and `resolveSession` (W1, W2; BR1.1, BR1.2, BR5.5, BR5.6; CN-SP1, CN-SP2,
// CN-SP11, CN-SP14, CN-SP15) against the in-memory store under the fake clock.
import { newId } from "@/contracts/server/ids/newId";
import { codeOf, harness, settle, T0, type Harness } from "./harness";

const MIN = 60_000;
let h: Harness;
afterEach(() => h.stop());

describe("startSession", () => {
  it("makes a new ACTIVE session at revision 0 and counts the start", async () => {
    h = harness();
    const started = await h.unit.service.startSession();
    if (!started.ok) throw new Error("start");
    expect(started.value.isNew).toBe(true);
    const view = await h.memory.readSession(started.value.sessionId);
    expect(view.ok && view.value?.session).toMatchObject({
      state: "ACTIVE",
      revision: 0,
      isProbe: false,
      lastActivityAt: T0,
    });
    const starts = await h.memory.sumStarts(T0 - MIN);
    expect(starts.ok && starts.value).toBe(1);
    expect(h.events()).toContain("session.started");
  });

  it("gives each session an ID of at least 128 random bits", async () => {
    h = harness();
    const ids = new Set<string>();
    for (let i = 0; i < 20; i += 1) ids.add(await h.start());
    expect(ids.size).toBe(20);
    for (const id of ids) expect(id.length).toBeGreaterThanOrEqual(22);
  });

  it("keeps a live session from its cookie without moving its activity", async () => {
    h = harness();
    const sessionId = await h.start();
    h.jump(5 * MIN);
    const again = await h.unit.service.startSession({ cookieValue: sessionId });
    expect(again.ok && again.value).toEqual({ sessionId, isNew: false });
    const view = await h.memory.readSession(sessionId);
    expect(view.ok && view.value?.session.lastActivityAt).toBe(T0);
    expect(view.ok && view.value?.session.revision).toBe(0);
  });

  it("starts the idle end of an over-idle cookie session with no claim, then a new session", async () => {
    h = harness();
    const old = await h.start();
    h.jump(31 * MIN);
    const started = await h.unit.service.startSession({ cookieValue: old });
    if (!started.ok) throw new Error("start");
    expect(started.value.isNew).toBe(true);
    expect(started.value.sessionId).not.toBe(old);
    const view = await h.memory.readSession(old);
    expect(view.ok && view.value?.session.state).toBe("ENDING");
    expect(view.ok && view.value?.session.ending?.reason).toBe("idle");
    expect(view.ok && view.value?.session.claimUntil).toBeUndefined();
  });

  it("R-01: keeps the cookie session when activity commits while preparationStatus is asked", async () => {
    h = harness();
    const old = await h.start();
    h.jump(31 * MIN);
    h.stubs.preparation.behaviour = async () => {
      // "Keep going" from another tab commits between the idle verdict's read and the mark.
      expect((await h.unit.service.touchActivity(old)).ok).toBe(true);
      return { ok: true, value: { preparing: false } };
    };
    const started = await h.unit.service.startSession({ cookieValue: old });
    expect(started.ok && started.value).toEqual({ sessionId: old, isNew: false });
    expect(h.stubs.preparation.calls).toBe(1);
    const view = await h.memory.readSession(old);
    expect(view.ok && view.value?.session).toMatchObject({
      state: "ACTIVE",
      lastActivityAt: T0 + 31 * MIN,
    });
    expect(h.memory.size()).toBe(1);
  });

  it("marks a probe session and does not count it", async () => {
    h = harness();
    const probe = await h.unit.service.startSession({ probe: true });
    if (!probe.ok) throw new Error("probe");
    const view = await h.memory.readSession(probe.value.sessionId);
    expect(view.ok && view.value?.session.isProbe).toBe(true);
    const starts = await h.memory.sumStarts(T0 - MIN);
    expect(starts.ok && starts.value).toBe(0);
  });

  it("starts a new session for a malformed or unknown cookie", async () => {
    h = harness();
    const malformed = await h.unit.service.startSession({ cookieValue: "not-an-id" });
    const unknown = await h.unit.service.startSession({ cookieValue: newId("SessionId") });
    expect(malformed.ok && malformed.value.isNew).toBe(true);
    expect(unknown.ok && unknown.value.isNew).toBe(true);
  });

  it("refuses an unknown field as VALIDATION_FAILED", async () => {
    h = harness();
    const raw = { extra: true } as unknown as Parameters<typeof h.unit.service.startSession>[0];
    expect(codeOf(await h.unit.service.startSession(raw))).toBe("VALIDATION_FAILED");
  });

  it("answers STORE_UNAVAILABLE when the session cannot be created", async () => {
    h = harness({ fault: (op) => (op === "createSession" ? "STORE_UNAVAILABLE" : undefined) });
    expect(codeOf(await h.unit.service.startSession())).toBe("STORE_UNAVAILABLE");
  });

  it("still answers the session when only the start count fails", async () => {
    h = harness({ fault: (op) => (op === "addStart" ? "STORE_UNAVAILABLE" : undefined) });
    const started = await h.unit.service.startSession();
    expect(started.ok).toBe(true);
  });

  it("answers STORE_UNAVAILABLE, not a new session, when the cookie session cannot be read", async () => {
    h = harness();
    const sessionId = await h.start();
    const failing = harness({
      fault: (op) => (op === "readSession" ? "STORE_UNAVAILABLE" : undefined),
    });
    h.stop();
    h = failing;
    expect(codeOf(await h.unit.service.startSession({ cookieValue: sessionId }))).toBe(
      "STORE_UNAVAILABLE",
    );
  });
});

describe("resolveSession", () => {
  it("answers the session, its gates, answersLocked and patientDeceased", async () => {
    h = harness();
    const sessionId = await h.ready();
    const resolved = await h.unit.service.resolveSession({ cookieValue: sessionId });
    expect(resolved.ok && resolved.value).toEqual({
      sessionId,
      gates: {
        noticeShown: true,
        processingConsent: true,
        declarationsComplete: true,
        betaAnswered: true,
      },
      answersLocked: false,
      patientDeceased: false,
    });
  });

  it("gives a malformed and an unknown cookie the same SESSION_INVALID", async () => {
    h = harness();
    const malformed = await h.unit.service.resolveSession({ cookieValue: "%%%" });
    const unknown = await h.unit.service.resolveSession({ cookieValue: newId("SessionId") });
    expect([codeOf(malformed), codeOf(unknown)]).toEqual(["SESSION_INVALID", "SESSION_INVALID"]);
    expect(malformed.ok || unknown.ok ? "" : malformed.error.reason).toBe(
      unknown.ok ? "" : unknown.error.reason,
    );
  });

  it("refuses an ENDING session, but answers it for discard and finish", async () => {
    h = harness();
    const sessionId = await h.start();
    await h.memory.markEnding(sessionId, { reason: "finished", now: Date.now() });
    expect(codeOf(await h.unit.service.resolveSession({ cookieValue: sessionId }))).toBe(
      "SESSION_INVALID",
    );
    for (const purpose of ["discard", "finish"] as const) {
      const resolved = await h.unit.service.resolveSession({ cookieValue: sessionId, purpose });
      expect(resolved.ok && resolved.value.sessionId).toBe(sessionId);
    }
  });

  it("at 30:00 makes the ENDING write only, with no claim, and answers SESSION_INVALID", async () => {
    h = harness();
    const sessionId = await h.start();
    h.jump(30 * MIN);
    expect(codeOf(await h.unit.service.resolveSession({ cookieValue: sessionId }))).toBe(
      "SESSION_INVALID",
    );
    const view = await h.memory.readSession(sessionId);
    expect(view.ok && view.value?.session).toMatchObject({ state: "ENDING" });
    expect(view.ok && view.value?.session.claimUntil).toBeUndefined();
    expect(h.stubs.owners["document-intake"].calls).toBe(0);
  });

  it("R-01: serves the session when activity commits while preparationStatus is asked", async () => {
    h = harness();
    const sessionId = await h.ready();
    h.jump(31 * MIN);
    h.stubs.preparation.behaviour = async () => {
      expect((await h.unit.service.touchActivity(sessionId)).ok).toBe(true);
      return { ok: true, value: { preparing: false } };
    };
    const resolved = await h.unit.service.resolveSession({ cookieValue: sessionId });
    expect(resolved.ok && resolved.value).toMatchObject({
      sessionId,
      gates: { processingConsent: true, declarationsComplete: true },
    });
    const view = await h.memory.readSession(sessionId);
    expect(view.ok && view.value?.session.state).toBe("ACTIVE");
    expect(view.ok && view.value?.session.ending).toBeUndefined();
    expect(h.events()).not.toContain("session.ending");
  });

  it("R-01: a session that turned ENDING while preparationStatus was asked is still refused", async () => {
    h = harness();
    const sessionId = await h.start();
    h.jump(31 * MIN);
    h.stubs.preparation.behaviour = async () => {
      await h.unit.service.touchActivity(sessionId);
      await h.memory.markEnding(sessionId, { reason: "discarded", now: Date.now() });
      return { ok: true, value: { preparing: false } };
    };
    expect(codeOf(await h.unit.service.resolveSession({ cookieValue: sessionId }))).toBe(
      "SESSION_INVALID",
    );
  });

  it("serves a session at 29:59 without asking case-processing", async () => {
    h = harness();
    const sessionId = await h.start();
    h.jump(30 * MIN - 1000);
    expect((await h.unit.service.resolveSession({ cookieValue: sessionId })).ok).toBe(true);
    expect(h.stubs.preparation.calls).toBe(0);
  });

  it("does not end a session at 30:00 for discard or finish (no idle check)", async () => {
    h = harness();
    const sessionId = await h.start();
    h.jump(35 * MIN);
    const resolved = await h.unit.service.resolveSession({
      cookieValue: sessionId,
      purpose: "discard",
    });
    expect(resolved.ok).toBe(true);
    const view = await h.memory.readSession(sessionId);
    expect(view.ok && view.value?.session.state).toBe("ACTIVE");
  });

  it("serves a 30-minute idle session whose report is being prepared", async () => {
    h = harness();
    const sessionId = await h.start();
    h.stubs.preparation.behaviour = async () => ({ ok: true, value: { preparing: true } });
    h.jump(40 * MIN);
    expect((await h.unit.service.resolveSession({ cookieValue: sessionId })).ok).toBe(true);
    expect(h.stubs.preparation.calls).toBe(1);
  });

  it("serves the request when preparationStatus fails below the ceiling (BR5.6)", async () => {
    h = harness();
    const sessionId = await h.start();
    h.stubs.preparation.behaviour = "fail";
    h.jump(31 * MIN);
    expect((await h.unit.service.resolveSession({ cookieValue: sessionId })).ok).toBe(true);
  });

  it("serves the request when preparationStatus hangs, after its 2 s cap", async () => {
    h = harness();
    const sessionId = await h.start();
    h.stubs.preparation.behaviour = "hang";
    h.jump(31 * MIN);
    const before = Date.now();
    const resolved = await settle(h, h.unit.service.resolveSession({ cookieValue: sessionId }));
    expect(resolved.ok).toBe(true);
    expect(Date.now() - before).toBeLessThanOrEqual(2_100);
  });

  it("ends a session at the 2-hour ceiling without asking case-processing", async () => {
    h = harness();
    const sessionId = await h.start();
    h.stubs.preparation.behaviour = async () => ({ ok: true, value: { preparing: true } });
    h.jump(120 * MIN);
    expect(codeOf(await h.unit.service.resolveSession({ cookieValue: sessionId }))).toBe(
      "SESSION_INVALID",
    );
    expect(h.stubs.preparation.calls).toBe(0);
  });

  it("counts idle time from the end of preparation", async () => {
    h = harness();
    const sessionId = await h.start();
    const endedAt = new Date(T0 + 12 * MIN).toISOString();
    h.stubs.preparation.behaviour = async () => ({
      ok: true,
      value: { preparing: false, preparationEndedAt: endedAt },
    });
    h.jump(41 * MIN);
    expect((await h.unit.service.resolveSession({ cookieValue: sessionId })).ok).toBe(true);
    h.jump(1 * MIN);
    expect(codeOf(await h.unit.service.resolveSession({ cookieValue: sessionId }))).toBe(
      "SESSION_INVALID",
    );
  });

  it("never answers live on a store failure", async () => {
    h = harness({ fault: (op) => (op === "readSession" ? "STORE_UNAVAILABLE" : undefined) });
    const result = await h.unit.service.resolveSession({ cookieValue: newId("SessionId") });
    expect(codeOf(result)).toBe("STORE_UNAVAILABLE");
  });

  it("answers STORE_UNAVAILABLE when the idle-end write fails, never the session", async () => {
    h = harness({ fault: (op) => (op === "markEnding" ? "STORE_UNAVAILABLE" : undefined) });
    const sessionId = await h.start();
    h.jump(31 * MIN);
    expect(codeOf(await h.unit.service.resolveSession({ cookieValue: sessionId }))).toBe(
      "STORE_UNAVAILABLE",
    );
  });

  it("is not activity", async () => {
    h = harness();
    const sessionId = await h.start();
    h.jump(10 * MIN);
    await h.unit.service.resolveSession({ cookieValue: sessionId });
    const view = await h.memory.readSession(sessionId);
    expect(view.ok && view.value?.session.lastActivityAt).toBe(T0);
  });
});
