// Step 21: the service scenarios of functional-spec section 13 (S1 to S14, S20, S22, S26 to S28),
// plus the races of reliability-design section 6. Until the idle sweep is built (Step 33), the idle
// end of S10, S12 and S14 is the request-time check (CN-SP14); the sweep's own part follows in
// Group 3. Synthetic sessions only.
import type { SessionId } from "@/contracts/types/ids";
import { fail } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import type { SessionStore } from "@/units/session-privacy/store/store";
import { InMemorySessionStore } from "@/units/session-privacy/store/inMemoryStore";
import { codeOf, harness, KNOWN, progressOf, settle, T0, type Harness } from "../service/harness";

const MIN = 60_000;
let h: Harness;
afterEach(() => h.stop());

const consent = (sessionId: SessionId, processingConsent = true) =>
  h.unit.service.recordConsent({
    sessionId,
    noticeShown: true,
    processingConsent,
    noticeVersion: KNOWN.notice,
    consentWordingVersion: KNOWN.consentWording,
  });

const view = async (sessionId: SessionId) => {
  const read = await h.memory.readSession(sessionId);
  if (!read.ok) throw new Error("read");
  return read.value;
};

/** A store whose `method` runs `before` once, on its first call, ahead of the real call. */
function hooked(
  method: keyof SessionStore,
  before: (store: InMemorySessionStore) => Promise<void>,
): (store: InMemorySessionStore) => SessionStore {
  return (store) => {
    let done = false;
    return new Proxy(store, {
      get(target, key, receiver) {
        const real = Reflect.get(target, key, receiver) as unknown;
        if (key !== method || typeof real !== "function") return real;
        return async (...args: unknown[]) => {
          if (!done) {
            done = true;
            await before(target);
          }
          return (real as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  };
}

describe("service scenarios", () => {
  it("S1: Priya consents, says 'Mine', authorises and the gates pass", async () => {
    h = harness();
    const started = await h.unit.service.startSession();
    if (!started.ok) throw new Error("start");
    const sessionId = started.value.sessionId;
    expect((await consent(sessionId)).ok).toBe(true);
    expect(
      (
        await h.unit.service.recordDeclaration({
          sessionId,
          relationship: "self",
          authorisedToShare: true,
        })
      ).ok,
    ).toBe(true);
    const stored = await view(sessionId);
    expect(stored?.consent).toMatchObject({
      noticeVersion: KNOWN.notice,
      consentWordingVersion: KNOWN.consentWording,
    });
    expect((await h.unit.service.lockAnswers(sessionId)).ok).toBe(true);
    expect(h.logs.raw()).not.toContain("self");
  });

  it("S2: a fresh session with no consent cannot pass the upload gate", async () => {
    h = harness();
    const sessionId = await h.start();
    expect(codeOf(await h.unit.service.lockAnswers(sessionId))).toBe("GATE_NOT_PASSED");
    const resolved = await h.unit.service.resolveSession({ cookieValue: sessionId });
    expect(resolved.ok && resolved.value.gates.processingConsent).toBe(false);
  });

  it("S3: 'My parent's', 18 or over and nothing else is DECLARATION_INCOMPLETE", async () => {
    h = harness();
    const sessionId = await h.start();
    const result = await h.unit.service.recordDeclaration({
      sessionId,
      relationship: "parent",
      authorisedToShare: true,
      patientIsMinor: false,
    });
    expect(codeOf(result)).toBe("DECLARATION_INCOMPLETE");
  });

  it("S4: a passed-away parent gives patientDeceased, never in the storage record", async () => {
    h = harness();
    const sessionId = await h.start();
    await consent(sessionId);
    await h.unit.service.recordDeclaration({
      sessionId,
      relationship: "parent",
      authorisedToShare: true,
      patientIsMinor: false,
      adultDeclaration: "patient-has-passed-away",
    });
    const resolved = await h.unit.service.resolveSession({ cookieValue: sessionId });
    expect(resolved.ok && resolved.value.patientDeceased).toBe(true);
    await h.unit.service.recordStorageConsent({ sessionId, keep: true });
    expect(JSON.stringify((await view(sessionId))?.consent)).not.toContain("passed");
  });

  it("S5: a parent of a minor with the guardian declaration completes, no proof asked", async () => {
    h = harness();
    const sessionId = await h.start();
    await consent(sessionId);
    const result = await h.unit.service.recordDeclaration({
      sessionId,
      relationship: "child",
      authorisedToShare: true,
      patientIsMinor: true,
      guardianDeclared: true,
    });
    expect(result.ok).toBe(true);
    expect((await h.unit.service.lockAnswers(sessionId)).ok).toBe(true);
  });

  it("S6: Priya declines, then goes back and consents", async () => {
    h = harness();
    const sessionId = await h.start();
    await consent(sessionId, false);
    await h.unit.service.recordDeclaration({
      sessionId,
      relationship: "self",
      authorisedToShare: true,
    });
    expect(codeOf(await h.unit.service.lockAnswers(sessionId))).toBe("GATE_NOT_PASSED");
    await consent(sessionId, true);
    expect((await h.unit.service.lockAnswers(sessionId)).ok).toBe(true);
  });

  it("S7: after the first chunk took the lock, a change of relationship is ANSWERS_LOCKED", async () => {
    h = harness();
    const sessionId = await h.ready();
    await h.unit.service.lockAnswers(sessionId);
    const change = await h.unit.service.recordDeclaration({
      sessionId,
      relationship: "self",
      authorisedToShare: true,
    });
    expect(codeOf(change)).toBe("ANSWERS_LOCKED");
  });

  it("S8: a decline in a second tab before the first chunk refuses the lock until she consents again", async () => {
    h = harness();
    const sessionId = await h.ready();
    await consent(sessionId, false);
    expect(codeOf(await h.unit.service.lockAnswers(sessionId))).toBe("GATE_NOT_PASSED");
    await consent(sessionId, true);
    expect((await h.unit.service.lockAnswers(sessionId)).ok).toBe(true);
  });

  it("S9: the store times out on lockAnswers; the resent chunk takes the lock", async () => {
    let hang = true;
    h = harness({
      wrap: (store) =>
        new Proxy(store, {
          get(target, key, receiver) {
            const real = Reflect.get(target, key, receiver) as unknown;
            if (key !== "familyWrite" || typeof real !== "function") return real;
            return (...args: unknown[]) =>
              hang
                ? Promise.resolve(fail("STORE_UNAVAILABLE", "timed out"))
                : (real as (...a: unknown[]) => unknown).apply(target, args);
          },
        }),
    });
    hang = false;
    const sessionId = await h.ready();
    hang = true;
    expect(codeOf(await h.unit.service.lockAnswers(sessionId))).toBe("STORE_UNAVAILABLE");
    expect((await view(sessionId))?.session.answersLockedAt).toBeUndefined();
    hang = false;
    expect((await h.unit.service.lockAnswers(sessionId)).ok).toBe(true);
  });

  it("S10: prepared 10:00 to 10:12, warned at 10:37, refused from 10:42 and ENDING at once", async () => {
    h = harness();
    const sessionId = await h.ready();
    const endedAt = new Date(T0 + 12 * MIN).toISOString();
    h.stubs.preparation.behaviour = async () =>
      Date.now() < T0 + 12 * MIN
        ? { ok: true, value: { preparing: true } }
        : { ok: true, value: { preparing: false, preparationEndedAt: endedAt } };
    h.jump(11 * MIN);
    const preparing = await h.unit.service.idleStatus(sessionId);
    expect(preparing.ok && preparing.value.paused).toBe(true);
    h.jump(26 * MIN);
    const warned = await h.unit.service.idleStatus(sessionId);
    expect(warned.ok && warned.value.warn).toBe(true);
    h.jump(4 * MIN + 59_000);
    expect((await h.unit.service.resolveSession({ cookieValue: sessionId })).ok).toBe(true);
    h.jump(1_000);
    expect(codeOf(await h.unit.service.resolveSession({ cookieValue: sessionId }))).toBe(
      "SESSION_INVALID",
    );
    expect((await view(sessionId))?.session.state).toBe("ENDING");
  });

  it("S11: a keep-alive each minute while reading for 40 minutes keeps the session, no warning", async () => {
    h = harness();
    const sessionId = await h.ready();
    for (let minute = 1; minute <= 40; minute += 1) {
      h.jump(MIN);
      await h.unit.service.touchActivity(sessionId);
      const status = await h.unit.service.idleStatus(sessionId);
      expect(status.ok && status.value.warn).toBe(false);
    }
    expect((await view(sessionId))?.session.state).toBe("ACTIVE");
  });

  it("S12: after 45 minutes asleep the next request finds the session ended", async () => {
    h = harness();
    const sessionId = await h.ready();
    h.jump(45 * MIN);
    expect(codeOf(await h.unit.service.resolveSession({ cookieValue: sessionId }))).toBe(
      "SESSION_INVALID",
    );
    expect((await view(sessionId))?.session.ending?.reason).toBe("idle");
  });

  it("S13: a reload after 35 minutes starts the old session's idle end and answers a new session", async () => {
    h = harness();
    const old = await h.ready();
    h.jump(35 * MIN);
    const started = await h.unit.service.startSession({ cookieValue: old });
    expect(started.ok && started.value.isNew).toBe(true);
    expect((await view(old))?.session.state).toBe("ENDING");
  });

  it("S14: preparationStatus failing keeps a 30-minute idle session; it ends once it answers", async () => {
    h = harness();
    const sessionId = await h.ready();
    h.stubs.preparation.behaviour = "fail";
    h.jump(30 * MIN);
    for (let minute = 0; minute < 3; minute += 1) {
      expect((await h.unit.service.resolveSession({ cookieValue: sessionId })).ok).toBe(true);
      h.jump(MIN);
    }
    h.stubs.preparation.behaviour = "ok";
    expect(codeOf(await h.unit.service.resolveSession({ cookieValue: sessionId }))).toBe(
      "SESSION_INVALID",
    );
  });

  it("S20: yes, then no, then the tab closes: ended as idle with no record stored", async () => {
    h = harness();
    const sessionId = await h.ready();
    await h.unit.service.recordStorageConsent({ sessionId, keep: true });
    await h.unit.service.recordStorageConsent({ sessionId, keep: false });
    const ended = await settle(h, h.unit.service.endSession({ sessionId, reason: "idle" }));
    expect(ended.ok && ended.value.deletionConfirmed).toBe(true);
    expect(h.stubs.storeRecord.calls).toBe(0);
    expect(await view(sessionId)).toBeUndefined();
  });

  it("S22: storage-consent before the report is ready is GATE_NOT_PASSED", async () => {
    h = harness();
    const sessionId = await h.ready();
    h.stubs.progress.behaviour = async () => ({ ok: true, value: progressOf(false) });
    expect(codeOf(await h.unit.service.recordStorageConsent({ sessionId, keep: true }))).toBe(
      "GATE_NOT_PASSED",
    );
  });

  it("S26: with the beta on, a declining tester can upload and betaConsentFor is null", async () => {
    h = harness({ betaEnabled: true });
    const sessionId = await h.ready();
    expect((await h.unit.service.lockAnswers(sessionId)).ok).toBe(true);
    const id = await h.unit.betaConsent.betaConsentFor(sessionId);
    expect(id.ok && id.value).toBeNull();
  });

  it("S27: the beta answer and its ID survive a later consent-wording change, and while ENDING", async () => {
    h = harness({ betaEnabled: true });
    const sessionId = await h.start();
    await consent(sessionId);
    await h.unit.service.recordBetaConsent({ sessionId, agree: true, betaTextVersion: KNOWN.beta });
    const id = (await view(sessionId))?.consent?.beta?.betaConsentId;
    await consent(sessionId);
    expect((await view(sessionId))?.consent?.beta?.betaConsentId).toBe(id);
    await h.memory.markEnding(sessionId, { reason: "finished", now: Date.now() });
    const during = await h.unit.betaConsent.betaConsentFor(sessionId);
    expect(during.ok && during.value).toBe(id);
  });

  it("S28: isLive answers unavailable while the session store is down", async () => {
    h = harness({ fault: (op) => (op === "readSession" ? "STORE_UNAVAILABLE" : undefined) });
    expect(await h.unit.liveness.isLive(newId("SessionId"))).toEqual({
      ok: true,
      value: "unavailable",
    });
  });
});

describe("races", () => {
  it("two writes racing on one session both land, each decided again on its conflict", async () => {
    h = harness();
    const sessionId = await h.start();
    const [a, b] = await Promise.all([
      consent(sessionId),
      h.unit.service.recordDeclaration({
        sessionId,
        relationship: "self",
        authorisedToShare: true,
      }),
    ]);
    expect([a.ok, b.ok]).toEqual([true, true]);
    const stored = await view(sessionId);
    expect(stored?.consent?.processingConsent).toBe("given");
    expect(stored?.declaration?.complete).toBe(true);
    expect(stored?.session.revision).toBe(2);
  });

  it("a write racing the ENDING write loses: SESSION_INVALID and nothing recorded", async () => {
    let sessionId = "" as SessionId;
    h = harness({
      wrap: hooked("familyWrite", async (store) => {
        await store.markEnding(sessionId, { reason: "discarded", now: Date.now() });
      }),
    });
    // `start` does not use familyWrite, so the hook fires on the consent below.
    sessionId = await h.start();
    expect(codeOf(await consent(sessionId))).toBe("SESSION_INVALID");
    expect((await view(sessionId))?.consent).toBeUndefined();
  });

  it("a session that keeps changing answers STORE_UNAVAILABLE after 3 decisions", async () => {
    h = harness({
      wrap: (store) =>
        new Proxy(store, {
          get(target, key, receiver) {
            const real = Reflect.get(target, key, receiver) as unknown;
            if (key !== "familyWrite") return real;
            return async () => ({ ok: true, value: "conflict" });
          },
        }),
    });
    const sessionId = await h.start();
    expect(codeOf(await consent(sessionId))).toBe("STORE_UNAVAILABLE");
  });

  it("a store failure never answers a live session", async () => {
    let down = false;
    h = harness({
      fault: (op) => (down && op === "readSession" ? "STORE_UNAVAILABLE" : undefined),
    });
    const sessionId = await h.ready();
    down = true;
    expect(codeOf(await h.unit.service.resolveSession({ cookieValue: sessionId }))).toBe(
      "STORE_UNAVAILABLE",
    );
    expect(codeOf(await h.unit.service.lockAnswers(sessionId))).toBe("STORE_UNAVAILABLE");
    expect(await h.unit.liveness.isLive(sessionId)).toEqual({ ok: true, value: "unavailable" });
  });
});
