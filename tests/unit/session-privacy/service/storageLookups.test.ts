// Step 21: `recordStorageConsent`, `isLive` and `betaConsentFor` (W15 to W17; BR8.1, BR8.2, BR9.1,
// BR9.3, BR10.1; CN-SP8; CN-DI4).
import type { SessionId } from "@/contracts/types/ids";
import { fail } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { codeOf, harness, KNOWN, progressOf, settle, type Harness } from "./harness";

let h: Harness;
afterEach(() => h.stop());

const consentOf = async (sessionId: SessionId) => {
  const view = await h.memory.readSession(sessionId);
  if (!view.ok || !view.value) throw new Error("read");
  return view.value.consent;
};

describe("recordStorageConsent", () => {
  it("records yes once the report is ready, and the latest answer replaces it (BR8.2)", async () => {
    h = harness();
    const sessionId = await h.ready();
    expect((await h.unit.service.recordStorageConsent({ sessionId, keep: true })).ok).toBe(true);
    expect((await consentOf(sessionId))?.storageConsent).toBe("yes");
    await h.unit.service.recordStorageConsent({ sessionId, keep: false });
    expect((await consentOf(sessionId))?.storageConsent).toBe("no");
  });

  it("is accepted after the upload lock", async () => {
    h = harness();
    const sessionId = await h.ready();
    await h.unit.service.lockAnswers(sessionId);
    expect((await h.unit.service.recordStorageConsent({ sessionId, keep: true })).ok).toBe(true);
  });

  it("refuses with GATE_NOT_PASSED before the report is ready (BR8.1)", async () => {
    h = harness();
    const sessionId = await h.ready();
    h.stubs.progress.behaviour = async () => ({ ok: true, value: progressOf(false) });
    expect(codeOf(await h.unit.service.recordStorageConsent({ sessionId, keep: true }))).toBe(
      "GATE_NOT_PASSED",
    );
    expect((await consentOf(sessionId))?.storageConsent).toBe("unanswered");
  });

  it("refuses with GATE_NOT_PASSED when there is no job", async () => {
    h = harness();
    const sessionId = await h.ready();
    h.stubs.progress.behaviour = async () => fail("NOT_FOUND", "no job");
    expect(codeOf(await h.unit.service.recordStorageConsent({ sessionId, keep: true }))).toBe(
      "GATE_NOT_PASSED",
    );
  });

  it("answers case-processing's failure, and STORE_UNAVAILABLE when progress hangs", async () => {
    h = harness();
    const sessionId = await h.ready();
    h.stubs.progress.behaviour = "fail";
    expect(codeOf(await h.unit.service.recordStorageConsent({ sessionId, keep: true }))).toBe(
      "STORE_UNAVAILABLE",
    );
    h.stubs.progress.behaviour = "hang";
    const hung = await settle(h, h.unit.service.recordStorageConsent({ sessionId, keep: true }));
    expect(codeOf(hung)).toBe("STORE_UNAVAILABLE");
  });

  it("answers SESSION_INVALID for an ENDING session", async () => {
    h = harness();
    const sessionId = await h.ready();
    await h.memory.markEnding(sessionId, { reason: "finished", now: Date.now() });
    expect(codeOf(await h.unit.service.recordStorageConsent({ sessionId, keep: true }))).toBe(
      "SESSION_INVALID",
    );
  });

  it("never logs the answer", async () => {
    h = harness();
    const sessionId = await h.ready();
    await h.unit.service.recordStorageConsent({ sessionId, keep: true });
    expect(h.events()).toContain("session.storage-answer");
    expect(h.logs.raw()).not.toMatch(/"keep"|"yes"/);
  });
});

describe("isLive", () => {
  it("answers live for an ACTIVE session", async () => {
    h = harness();
    const sessionId = await h.start();
    const answer = await h.unit.liveness.isLive(sessionId);
    expect(answer.ok && answer.value).toBe("live");
  });

  it("answers ended for an ENDING session and for no row", async () => {
    h = harness();
    const sessionId = await h.start();
    await h.memory.markEnding(sessionId, { reason: "idle", now: Date.now() });
    const ending = await h.unit.liveness.isLive(sessionId);
    const missing = await h.unit.liveness.isLive(newId("SessionId"));
    expect([ending.ok && ending.value, missing.ok && missing.value]).toEqual(["ended", "ended"]);
  });

  it("answers unavailable on a store failure and on a malformed ID, always as a success", async () => {
    h = harness({ fault: (op) => (op === "readSession" ? "STORE_UNAVAILABLE" : undefined) });
    const down = await h.unit.liveness.isLive(newId("SessionId"));
    const malformed = await h.unit.liveness.isLive("nope" as SessionId);
    expect(down).toEqual({ ok: true, value: "unavailable" });
    expect(malformed).toEqual({ ok: true, value: "unavailable" });
  });

  it("answers unavailable when the store hangs past 5 s", async () => {
    h = harness({
      wrap: (store) =>
        new Proxy(store, {
          get: (target, key, receiver) =>
            key === "readSession"
              ? () => new Promise(() => undefined)
              : Reflect.get(target, key, receiver),
        }),
    });
    const answer = await settle(h, h.unit.liveness.isLive(newId("SessionId")));
    expect(answer).toEqual({ ok: true, value: "unavailable" });
  });
});

describe("betaConsentFor", () => {
  it("answers the agreed tester's ID while ACTIVE and while ENDING (BR9.3)", async () => {
    h = harness({ betaEnabled: true });
    const sessionId = await h.start();
    await h.unit.service.recordConsent({
      sessionId,
      noticeShown: true,
      processingConsent: true,
      noticeVersion: KNOWN.notice,
      consentWordingVersion: KNOWN.consentWording,
    });
    await h.unit.service.recordBetaConsent({ sessionId, agree: true, betaTextVersion: KNOWN.beta });
    const id = (await consentOf(sessionId))?.beta?.betaConsentId;
    const active = await h.unit.betaConsent.betaConsentFor(sessionId);
    expect(active.ok && active.value).toBe(id);
    await h.memory.markEnding(sessionId, { reason: "finished", now: Date.now() });
    const ending = await h.unit.betaConsent.betaConsentFor(sessionId);
    expect(ending.ok && ending.value).toBe(id);
  });

  it("answers null for a decline, no answer, an unknown session and the switch off", async () => {
    h = harness({ betaEnabled: true });
    const sessionId = await h.ready();
    const declined = await h.unit.betaConsent.betaConsentFor(sessionId);
    const unknown = await h.unit.betaConsent.betaConsentFor(newId("SessionId"));
    expect([declined.ok && declined.value, unknown.ok && unknown.value]).toEqual([null, null]);
    const off = harness();
    h.stop();
    h = off;
    const none = await h.unit.betaConsent.betaConsentFor(await h.start());
    expect(none.ok && none.value).toBeNull();
  });

  it("answers STORE_UNAVAILABLE on a store failure", async () => {
    h = harness({
      betaEnabled: true,
      fault: (op) => (op === "readSession" ? "STORE_UNAVAILABLE" : undefined),
    });
    expect(codeOf(await h.unit.betaConsent.betaConsentFor(newId("SessionId")))).toBe(
      "STORE_UNAVAILABLE",
    );
  });
});
