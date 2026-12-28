// Step 21: the family's answers — `recordConsent`, `recordDeclaration`, `recordBetaConsent` and
// `lockAnswers` (W4 to W7; BR2.1 to BR2.4, BR3.1 to BR3.7, BR4.1, BR9.1, BR9.2; CN-SP3 to CN-SP7).
import type { SessionId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import { codeOf, harness, KNOWN, type Harness } from "./harness";

let h: Harness;
afterEach(() => h.stop());

const consentOf = (sessionId: SessionId, processingConsent = true) => ({
  sessionId,
  noticeShown: true,
  processingConsent,
  noticeVersion: KNOWN.notice,
  consentWordingVersion: KNOWN.consentWording,
});

const read = async (sessionId: SessionId) => {
  const view = await h.memory.readSession(sessionId);
  if (!view.ok || !view.value) throw new Error("read");
  return view.value;
};

describe("recordConsent", () => {
  it("records the notice, the processing answer and both version IDs", async () => {
    h = harness();
    const sessionId = await h.start();
    expect((await h.unit.service.recordConsent(consentOf(sessionId))).ok).toBe(true);
    const view = await read(sessionId);
    expect(view.consent).toMatchObject({
      noticeVersion: KNOWN.notice,
      consentWordingVersion: KNOWN.consentWording,
      processingConsent: "given",
      storageConsent: "unanswered",
    });
  });

  it("records a decline, which keeps the consent gate closed (BR2.2)", async () => {
    h = harness();
    const sessionId = await h.start();
    await h.unit.service.recordConsent(consentOf(sessionId, false));
    const resolved = await h.unit.service.resolveSession({ cookieValue: sessionId });
    expect(resolved.ok && resolved.value.gates.processingConsent).toBe(false);
  });

  it("refuses an unknown notice or consent-wording version ID", async () => {
    h = harness();
    const sessionId = await h.start();
    const badNotice = { ...consentOf(sessionId), noticeVersion: "notice-v0" };
    const badWording = { ...consentOf(sessionId), consentWordingVersion: "consent-v9" };
    expect(codeOf(await h.unit.service.recordConsent(badNotice))).toBe("VALIDATION_FAILED");
    expect(codeOf(await h.unit.service.recordConsent(badWording))).toBe("VALIDATION_FAILED");
    expect((await read(sessionId)).consent).toBeUndefined();
  });

  it("refuses a consent without the notice shown", async () => {
    h = harness();
    const sessionId = await h.start();
    const raw = { ...consentOf(sessionId), noticeShown: false };
    expect(codeOf(await h.unit.service.recordConsent(raw))).toBe("VALIDATION_FAILED");
  });

  it("keeps the first notice time and the storage answer when consent is answered again", async () => {
    h = harness();
    const sessionId = await h.start();
    await h.unit.service.recordConsent(consentOf(sessionId, false));
    const first = (await read(sessionId)).consent!;
    h.jump(60_000);
    await h.unit.service.recordConsent(consentOf(sessionId, true));
    const second = (await read(sessionId)).consent!;
    expect(second.noticeShownAt).toBe(first.noticeShownAt);
    expect(second.processingConsent).toBe("given");
    expect(second.processingDecidedAt).toBeGreaterThan(first.processingDecidedAt);
  });

  it("answers SESSION_INVALID for an unknown or ENDING session", async () => {
    h = harness();
    const ending = await h.start();
    await h.memory.markEnding(ending, { reason: "finished", now: Date.now() });
    expect(codeOf(await h.unit.service.recordConsent(consentOf(newId("SessionId"))))).toBe(
      "SESSION_INVALID",
    );
    expect(codeOf(await h.unit.service.recordConsent(consentOf(ending)))).toBe("SESSION_INVALID");
  });

  it("refuses an unknown field", async () => {
    h = harness();
    const sessionId = await h.start();
    const raw = { ...consentOf(sessionId), beta: true } as unknown as ReturnType<typeof consentOf>;
    expect(codeOf(await h.unit.service.recordConsent(raw))).toBe("VALIDATION_FAILED");
  });

  it("answers STORE_UNAVAILABLE when the store fails, recording nothing", async () => {
    h = harness({ fault: (op) => (op === "familyWrite" ? "STORE_UNAVAILABLE" : undefined) });
    const sessionId = await h.start();
    expect(codeOf(await h.unit.service.recordConsent(consentOf(sessionId)))).toBe(
      "STORE_UNAVAILABLE",
    );
    expect((await read(sessionId)).consent).toBeUndefined();
  });
});

describe("recordDeclaration", () => {
  it("completes the self path with the authorisation alone", async () => {
    h = harness();
    const sessionId = await h.start();
    const result = await h.unit.service.recordDeclaration({
      sessionId,
      relationship: "self",
      authorisedToShare: true,
    });
    expect(result.ok).toBe(true);
    expect((await read(sessionId)).declaration?.complete).toBe(true);
  });

  it("refuses a field of another path with VALIDATION_FAILED (BR3.2)", async () => {
    h = harness();
    const sessionId = await h.start();
    const result = await h.unit.service.recordDeclaration({
      sessionId,
      relationship: "self",
      authorisedToShare: true,
      patientIsMinor: false,
    });
    expect(codeOf(result)).toBe("VALIDATION_FAILED");
    expect((await read(sessionId)).declaration).toBeUndefined();
  });

  it("records an incomplete adult path and answers DECLARATION_INCOMPLETE (BR3.5)", async () => {
    h = harness();
    const sessionId = await h.start();
    const result = await h.unit.service.recordDeclaration({
      sessionId,
      relationship: "parent",
      authorisedToShare: true,
      patientIsMinor: false,
    });
    expect(codeOf(result)).toBe("DECLARATION_INCOMPLETE");
    expect((await read(sessionId)).declaration?.complete).toBe(false);
  });

  it("completes the guardian path with no proof asked (BR3.4)", async () => {
    h = harness();
    const sessionId = await h.start();
    const result = await h.unit.service.recordDeclaration({
      sessionId,
      relationship: "child",
      authorisedToShare: true,
      patientIsMinor: true,
      guardianDeclared: true,
    });
    expect(result.ok).toBe(true);
  });

  it("refuses an adult declaration on the minor path", async () => {
    h = harness();
    const sessionId = await h.start();
    const result = await h.unit.service.recordDeclaration({
      sessionId,
      relationship: "child",
      authorisedToShare: true,
      patientIsMinor: true,
      adultDeclaration: "patient-agrees",
    });
    expect(codeOf(result)).toBe("VALIDATION_FAILED");
  });

  it("sets patientDeceased only for a complete passed-away declaration (BR3.7)", async () => {
    h = harness();
    const sessionId = await h.start();
    await h.unit.service.recordDeclaration({
      sessionId,
      relationship: "parent",
      authorisedToShare: true,
      patientIsMinor: false,
      adultDeclaration: "patient-has-passed-away",
    });
    const resolved = await h.unit.service.resolveSession({ cookieValue: sessionId });
    expect(resolved.ok && resolved.value.patientDeceased).toBe(true);
    await h.unit.service.recordDeclaration({
      sessionId,
      relationship: "parent",
      authorisedToShare: false,
      patientIsMinor: false,
      adultDeclaration: "patient-has-passed-away",
    });
    const again = await h.unit.service.resolveSession({ cookieValue: sessionId });
    expect(again.ok && again.value.patientDeceased).toBe(false);
  });

  it("logs no declaration value", async () => {
    h = harness();
    const sessionId = await h.start();
    await h.unit.service.recordDeclaration({
      sessionId,
      relationship: "parent",
      authorisedToShare: true,
      patientIsMinor: false,
      adultDeclaration: "patient-has-passed-away",
    });
    expect(h.logs.raw()).not.toMatch(/passed-away|parent/);
  });
});

describe("recordBetaConsent", () => {
  it("refuses any beta answer while the switch is off", async () => {
    h = harness();
    const sessionId = await h.start();
    await h.unit.service.recordConsent(consentOf(sessionId));
    const result = await h.unit.service.recordBetaConsent({
      sessionId,
      agree: true,
      betaTextVersion: KNOWN.beta,
    });
    expect(codeOf(result)).toBe("VALIDATION_FAILED");
  });

  it("records an agreement with a new beta consent ID, kept when agreeing again", async () => {
    h = harness({ betaEnabled: true });
    const sessionId = await h.start();
    await h.unit.service.recordConsent(consentOf(sessionId));
    const answer = { sessionId, agree: true, betaTextVersion: KNOWN.beta };
    await h.unit.service.recordBetaConsent(answer);
    const first = (await read(sessionId)).consent?.beta?.betaConsentId;
    expect(first).toBeDefined();
    await h.unit.service.recordBetaConsent(answer);
    expect((await read(sessionId)).consent?.beta?.betaConsentId).toBe(first);
  });

  it("records a decline with no ID, which answers the beta gate", async () => {
    h = harness({ betaEnabled: true });
    const sessionId = await h.start();
    await h.unit.service.recordConsent(consentOf(sessionId));
    await h.unit.service.recordBetaConsent({
      sessionId,
      agree: false,
      betaTextVersion: KNOWN.beta,
    });
    const view = await read(sessionId);
    expect(view.consent?.beta).toMatchObject({ answer: "decline" });
    expect(view.consent?.beta?.betaConsentId).toBeUndefined();
  });

  it("refuses an unknown beta text version, and a beta answer before consent", async () => {
    h = harness({ betaEnabled: true });
    const sessionId = await h.start();
    const early = await h.unit.service.recordBetaConsent({
      sessionId,
      agree: true,
      betaTextVersion: KNOWN.beta,
    });
    expect(codeOf(early)).toBe("GATE_NOT_PASSED");
    await h.unit.service.recordConsent(consentOf(sessionId));
    const unknown = await h.unit.service.recordBetaConsent({
      sessionId,
      agree: true,
      betaTextVersion: "beta-v0",
    });
    expect(codeOf(unknown)).toBe("VALIDATION_FAILED");
  });
});

describe("lockAnswers", () => {
  it("locks once every gate passes; later answers are ANSWERS_LOCKED (BR2.4)", async () => {
    h = harness();
    const sessionId = await h.ready();
    expect((await h.unit.service.lockAnswers(sessionId)).ok).toBe(true);
    expect((await read(sessionId)).session.answersLockedAt).toBeDefined();
    expect(codeOf(await h.unit.service.recordConsent(consentOf(sessionId)))).toBe("ANSWERS_LOCKED");
    const declared = await h.unit.service.recordDeclaration({
      sessionId,
      relationship: "self",
      authorisedToShare: true,
    });
    expect(codeOf(declared)).toBe("ANSWERS_LOCKED");
    const resolved = await h.unit.service.resolveSession({ cookieValue: sessionId });
    expect(resolved.ok && resolved.value.answersLocked).toBe(true);
  });

  it("is safe to repeat: the second call writes nothing", async () => {
    h = harness();
    const sessionId = await h.ready();
    await h.unit.service.lockAnswers(sessionId);
    const revision = (await read(sessionId)).session.revision;
    expect((await h.unit.service.lockAnswers(sessionId)).ok).toBe(true);
    expect((await read(sessionId)).session.revision).toBe(revision);
  });

  it("refuses with GATE_NOT_PASSED while a gate is closed", async () => {
    h = harness();
    const sessionId = await h.start();
    expect(codeOf(await h.unit.service.lockAnswers(sessionId))).toBe("GATE_NOT_PASSED");
    await h.unit.service.recordConsent(consentOf(sessionId));
    expect(codeOf(await h.unit.service.lockAnswers(sessionId))).toBe("GATE_NOT_PASSED");
    expect((await read(sessionId)).session.answersLockedAt).toBeUndefined();
  });

  it("needs the beta answer while the switch is on", async () => {
    h = harness({ betaEnabled: true });
    const sessionId = await h.start();
    await h.unit.service.recordConsent(consentOf(sessionId));
    await h.unit.service.recordDeclaration({
      sessionId,
      relationship: "self",
      authorisedToShare: true,
    });
    expect(codeOf(await h.unit.service.lockAnswers(sessionId))).toBe("GATE_NOT_PASSED");
  });

  it("answers SESSION_INVALID for an ENDING session and VALIDATION_FAILED for a malformed ID", async () => {
    h = harness();
    const sessionId = await h.ready();
    await h.memory.markEnding(sessionId, { reason: "discarded", now: Date.now() });
    expect(codeOf(await h.unit.service.lockAnswers(sessionId))).toBe("SESSION_INVALID");
    expect(codeOf(await h.unit.service.lockAnswers("x" as SessionId))).toBe("VALIDATION_FAILED");
  });

  it("answers STORE_UNAVAILABLE when the lock cannot be written (S9)", async () => {
    let failing = false;
    h = harness({
      fault: (op) => (failing && op === "familyWrite" ? "STORE_UNAVAILABLE" : undefined),
    });
    const sessionId = await h.ready();
    failing = true;
    expect(codeOf(await h.unit.service.lockAnswers(sessionId))).toBe("STORE_UNAVAILABLE");
    failing = false;
    expect((await h.unit.service.lockAnswers(sessionId)).ok).toBe(true);
  });
});
