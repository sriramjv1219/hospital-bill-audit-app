// Step 55: the C7 behaviours the contracts unit's stand-in test checked
// (tests/unit/contracts/standins/sessionPrivacy.test.ts, removed with the stand-in), now against the
// real unit on the in-memory store with Jest's fake clock (C7; BR5.2, BR5.6, BR5.7, BR5.10, BR6.3;
// CN-SP11). Where the real unit's design differs from the stand-in's (the sweep ends idle sessions
// through its slots, owner attempts follow their retry policy), the test says so. Synthetic
// sessions only.
import type { SessionId } from "@/contracts/types/ids";
import type { RecordConsentInput } from "@/contracts/types/interfaces/units";
import { okVoid } from "@/contracts/server/errors/result";
import { deletionList } from "@/contracts/server/registry/sessionKeyed";
import { IDLE_LIMITS_S } from "@/units/session-privacy/settings";
import { codeOf, harness, KNOWN, settle, type Harness } from "../service/harness";

const S = 1_000;
const IDLE_LIMIT_MS = IDLE_LIMITS_S.end * S;

let h: Harness;
afterEach(() => h?.stop());

const consent = (
  sessionId: SessionId,
  patch: Partial<Omit<RecordConsentInput, "sessionId">> = {},
): RecordConsentInput => ({
  sessionId,
  noticeShown: true,
  processingConsent: true,
  noticeVersion: KNOWN.notice,
  consentWordingVersion: KNOWN.consentWording,
  ...patch,
});

async function stateOf(sessionId: SessionId): Promise<string> {
  const read = await h.memory.readSession(sessionId);
  if (!read.ok) throw new Error(read.error.code);
  return read.value?.session.state ?? "ENDED";
}

/** Sweep runs, one a minute, until nothing is left to do or `runs` ran. */
async function sweepRuns(runs: number): Promise<number> {
  let processed = 0;
  for (let run = 0; run < runs; run += 1) {
    const report = await settle(h, h.unit.service.idleSweep.run(), 120 * S);
    if (!report.ok) throw new Error(report.error.code);
    processed += report.value.processed;
    await h.advance(60 * S);
  }
  return processed;
}

describe("C7 against the real unit: startSession and resolveSession", () => {
  it("starts a new session with a random SessionId and closed gates", async () => {
    h = harness();
    const started = await h.unit.service.startSession();
    expect(started).toEqual({
      ok: true,
      value: { sessionId: expect.stringMatching(/^ses_/), isNew: true },
    });
    const sessionId = started.ok ? started.value.sessionId : ("" as SessionId);
    const resolved = await h.unit.service.resolveSession({ cookieValue: sessionId });
    expect(resolved).toMatchObject({
      ok: true,
      value: {
        sessionId,
        gates: {
          noticeShown: false,
          processingConsent: false,
          declarationsComplete: false,
          betaAnswered: true,
        },
        answersLocked: false,
        patientDeceased: false,
      },
    });
  });

  it("keeps an existing live session", async () => {
    h = harness();
    const sessionId = await h.start();
    expect(await h.unit.service.startSession({ cookieValue: sessionId })).toEqual({
      ok: true,
      value: { sessionId, isNew: false },
    });
  });

  it("starts a new session when the cookie is for an ended session or is garbage", async () => {
    h = harness();
    const sessionId = await h.start();
    await settle(h, h.unit.service.discardEverything(sessionId));
    const again = await h.unit.service.startSession({ cookieValue: sessionId });
    expect(again.ok && again.value.isNew).toBe(true);
    const garbage = await h.unit.service.startSession({ cookieValue: "not-a-session" });
    expect(garbage.ok && garbage.value.isNew).toBe(true);
  });

  it("answers SESSION_INVALID for a missing, malformed or ended session", async () => {
    h = harness();
    const sessionId = await h.start();
    await settle(h, h.unit.service.endSession({ sessionId, reason: "finished" }));
    for (const cookieValue of [sessionId, "ses_unknown", "x"]) {
      expect(codeOf(await h.unit.service.resolveSession({ cookieValue }))).toBe("SESSION_INVALID");
    }
  });
});

describe("C7 against the real unit: consent and declarations", () => {
  it("records notice and processing consent, and a decline", async () => {
    h = harness();
    const service = h.unit.service;
    const sessionId = await h.start();
    expect(await service.recordConsent(consent(sessionId, { processingConsent: false }))).toEqual(
      okVoid(),
    );
    let gates = await service.resolveSession({ cookieValue: sessionId });
    expect(gates.ok && gates.value.gates.processingConsent).toBe(false);
    await service.recordConsent(consent(sessionId));
    gates = await service.resolveSession({ cookieValue: sessionId });
    expect(gates.ok && gates.value.gates).toEqual({
      noticeShown: true,
      processingConsent: true,
      declarationsComplete: false,
      betaAnswered: true,
    });
  });

  it("refuses consent given without the notice, or with an unknown text version", async () => {
    h = harness();
    const service = h.unit.service;
    const sessionId = await h.start();
    const codes = [
      await service.recordConsent(consent(sessionId, { noticeShown: false })),
      await service.recordConsent(consent(sessionId, { noticeVersion: "notice-1999-01-01" })),
      await service.recordConsent(consent(sessionId, { consentWordingVersion: "consent-old" })),
    ].map(codeOf);
    expect(codes).toEqual(["VALIDATION_FAILED", "VALIDATION_FAILED", "VALIDATION_FAILED"]);
    const gates = await service.resolveSession({ cookieValue: sessionId });
    expect(gates.ok && gates.value.gates.processingConsent).toBe(false);
  });

  it.each([
    [{ relationship: "self", authorisedToShare: true }, "ok"],
    [
      {
        relationship: "parent",
        authorisedToShare: true,
        patientIsMinor: false,
        adultDeclaration: "patient-agrees",
      },
      "ok",
    ],
    [
      {
        relationship: "spouse",
        authorisedToShare: true,
        patientIsMinor: false,
        adultDeclaration: "patient-cannot-decide",
      },
      "ok",
    ],
    [
      {
        relationship: "parent",
        authorisedToShare: true,
        patientIsMinor: true,
        guardianDeclared: true,
      },
      "ok",
    ],
    [
      {
        relationship: "child",
        authorisedToShare: true,
        patientIsMinor: false,
        adultDeclaration: "patient-has-passed-away",
      },
      "ok",
    ],
    [{ relationship: "self", authorisedToShare: false }, "DECLARATION_INCOMPLETE"],
    [{ relationship: "parent", authorisedToShare: true }, "DECLARATION_INCOMPLETE"],
    [
      { relationship: "parent", authorisedToShare: true, patientIsMinor: false },
      "DECLARATION_INCOMPLETE",
    ],
    [
      { relationship: "parent", authorisedToShare: true, patientIsMinor: true },
      "DECLARATION_INCOMPLETE",
    ],
    [{ relationship: "self", authorisedToShare: true, patientIsMinor: false }, "VALIDATION_FAILED"],
    [
      {
        relationship: "parent",
        authorisedToShare: true,
        patientIsMinor: true,
        guardianDeclared: true,
        adultDeclaration: "patient-agrees",
      },
      "VALIDATION_FAILED",
    ],
    [
      {
        relationship: "parent",
        authorisedToShare: true,
        patientIsMinor: false,
        guardianDeclared: true,
        adultDeclaration: "patient-agrees",
      },
      "VALIDATION_FAILED",
    ],
  ] as const)("declaration %j answers %s", async (declaration, expected) => {
    h = harness();
    const sessionId = await h.start();
    const result = await h.unit.service.recordDeclaration({ sessionId, ...declaration });
    expect(codeOf(result)).toBe(expected);
    const gates = await h.unit.service.resolveSession({ cookieValue: sessionId });
    expect(gates.ok && gates.value.gates.declarationsComplete).toBe(expected === "ok");
  });

  it("answers patientDeceased only for a complete passed-away declaration", async () => {
    h = harness();
    const service = h.unit.service;
    const sessionId = await h.start();
    const deceased = async () => {
      const resolved = await service.resolveSession({ cookieValue: sessionId });
      return resolved.ok && resolved.value.patientDeceased;
    };
    const adult = { sessionId, relationship: "child", patientIsMinor: false } as const;
    await service.recordDeclaration({
      ...adult,
      authorisedToShare: false,
      adultDeclaration: "patient-has-passed-away",
    });
    expect(await deceased()).toBe(false);
    await service.recordDeclaration({
      ...adult,
      authorisedToShare: true,
      adultDeclaration: "patient-has-passed-away",
    });
    expect(await deceased()).toBe(true);
    await service.recordDeclaration({
      ...adult,
      authorisedToShare: true,
      adultDeclaration: "patient-agrees",
    });
    expect(await deceased()).toBe(false);
  });

  it("refuses every beta answer while the closed beta is off", async () => {
    h = harness();
    const sessionId = await h.start();
    const answer = await h.unit.service.recordBetaConsent({
      sessionId,
      agree: true,
      betaTextVersion: KNOWN.beta,
    });
    expect(codeOf(answer)).toBe("VALIDATION_FAILED");
  });

  it("locks the answers only once every gate is passed, then refuses changes", async () => {
    h = harness();
    const service = h.unit.service;
    const sessionId = await h.start();
    expect(codeOf(await service.lockAnswers(sessionId))).toBe("GATE_NOT_PASSED");
    await service.recordConsent(consent(sessionId));
    await service.recordDeclaration({ sessionId, relationship: "self", authorisedToShare: true });
    expect(await service.lockAnswers(sessionId)).toEqual(okVoid());
    expect(await service.lockAnswers(sessionId)).toEqual(okVoid());
    const resolved = await service.resolveSession({ cookieValue: sessionId });
    expect(resolved.ok && resolved.value.answersLocked).toBe(true);
    const codes = [
      await service.recordConsent(consent(sessionId, { processingConsent: false })),
      await service.recordDeclaration({
        sessionId,
        relationship: "self",
        authorisedToShare: false,
      }),
    ].map(codeOf);
    expect(codes).toEqual(["ANSWERS_LOCKED", "ANSWERS_LOCKED"]);
  });

  it("refuses consent, declarations and activity for an ended session", async () => {
    h = harness();
    const service = h.unit.service;
    const sessionId = await h.start();
    await settle(h, service.discardEverything(sessionId));
    const codes = [
      await service.recordConsent(consent(sessionId)),
      await service.recordDeclaration({ sessionId, relationship: "self", authorisedToShare: true }),
      await service.recordBetaConsent({ sessionId, agree: false, betaTextVersion: KNOWN.beta }),
      await service.lockAnswers(sessionId),
      await service.touchActivity(sessionId),
    ].map(codeOf);
    // With the beta switch off, recordBetaConsent answers VALIDATION_FAILED for every session
    // before it looks at one (functional-design rules, "beta switch off"); the stand-in answered
    // SESSION_INVALID here.
    expect(codes).toEqual([
      "SESSION_INVALID",
      "SESSION_INVALID",
      "VALIDATION_FAILED",
      "SESSION_INVALID",
      "SESSION_INVALID",
    ]);
  });
});

describe("C7 against the real unit: replaceExisting and endSession", () => {
  it("startSession with replaceExisting ends the cookie's session as discarded and says whether its deletion was confirmed (CN-SP11)", async () => {
    h = harness();
    const old = await h.start();
    const replaced = await settle(
      h,
      h.unit.service.startSession({ cookieValue: old, replaceExisting: true }),
    );
    expect(replaced).toEqual({
      ok: true,
      value: { sessionId: expect.stringMatching(/^ses_/), isNew: true, previousDeleted: true },
    });
    expect(replaced.ok && replaced.value.sessionId).not.toBe(old);
    expect(h.stubs.cancel.calls).toBe(1);
    expect(await stateOf(old)).toBe("ENDED");
  });

  it.each(["finished", "idle", "discarded"] as const)(
    "ends a session for reason %s through every owner",
    async (reason) => {
      h = harness();
      const sessionId = await h.start();
      expect(await settle(h, h.unit.service.endSession({ sessionId, reason }))).toEqual({
        ok: true,
        value: { ending: true, deletionConfirmed: true },
      });
      expect(h.stubs.cancel.calls).toBe(1);
      expect(
        Object.fromEntries(deletionList().map((owner) => [owner, h.stubs.owners[owner].calls])),
      ).toEqual({
        "document-intake": 1,
        "bill-analysis": 1,
        "case-processing": 1,
        "findings-report": 1,
        "feedback-insights": 1,
      });
      expect(await stateOf(sessionId)).toBe("ENDED");
    },
  );

  it("answers deletionConfirmed true for a session it does not hold: its ending has finished (NFR Design R-15)", async () => {
    h = harness();
    // The stand-in answered SESSION_INVALID; the real unit reads a missing row as an ending that
    // finished, so a retried "I'm done" answers truthfully, with no alert.
    const result = await h.unit.service.endSession({
      sessionId: "ses_AAAAAAAAAAAAAAAAAAAAAA" as SessionId,
      reason: "finished",
    });
    expect(result).toEqual({ ok: true, value: { ending: true, deletionConfirmed: true } });
    expect(h.alerts()).toEqual([]);
  });

  it("keeps a session ENDING with its recorded progress when an owner never confirms (BR5.6)", async () => {
    h = harness();
    h.stubs.owners["findings-report"].behaviour = "fail";
    const sessionId = await h.start();
    const answer = await settle(h, h.unit.service.endSession({ sessionId, reason: "finished" }));
    expect(answer.ok && answer.value.deletionConfirmed).toBe(false);
    const read = await h.memory.readSession(sessionId);
    const ending = read.ok ? read.value?.session.ending : undefined;
    expect(ending).toMatchObject({ reason: "finished", jobCancelled: true });
    expect(ending?.ownersConfirmed).toEqual(
      expect.arrayContaining([
        "document-intake",
        "bill-analysis",
        "case-processing",
        "feedback-insights",
      ]),
    );
    expect(ending?.ownersConfirmed).not.toContain("findings-report");
    // The real unit raises deletion-pending at the route deadline; the owner alert follows after
    // the owner's sixth failed attempt (S16, tests/unit/session-privacy/scenarios/ending.test.ts).
    expect(h.alerts()).toContain("alert.session-privacy.deletion-pending");
    expect((await h.unit.service.resolveSession({ cookieValue: sessionId })).ok).toBe(false);
  });

  it("discardEverything starts deletion with reason discarded", async () => {
    h = harness();
    const sessionId = await h.start();
    expect(await settle(h, h.unit.service.discardEverything(sessionId))).toEqual({
      ok: true,
      value: { deletionStarted: true, deletionConfirmed: true },
    });
    expect(await stateOf(sessionId)).toBe("ENDED");
  });

  it("answers storage consent and idle status for real (the stand-in's NOT_IMPLEMENTED is gone)", async () => {
    h = harness();
    const sessionId = await h.ready();
    expect(await h.unit.service.recordStorageConsent({ sessionId, keep: true })).toEqual(okVoid());
    expect((await h.unit.service.idleStatus(sessionId)).ok).toBe(true);
  });
});

describe("C7 against the real unit: the idle sweep (BR5.10, BR6.3)", () => {
  it("is a 60-second ScheduledJob", () => {
    h = harness();
    expect(h.unit.service.idleSweep).toEqual(
      expect.objectContaining({
        name: "session-idle-sweep",
        schedule: "every minute",
        intervalSeconds: 60,
      }),
    );
  });

  it("ends ACTIVE sessions idle 30 minutes or more and keeps the others", async () => {
    h = harness();
    const idle = await h.start();
    h.jump(60 * S);
    const recent = await h.start();
    h.jump(IDLE_LIMIT_MS - 60 * S);
    await sweepRuns(1);
    expect(await stateOf(idle)).toBe("ENDED");
    expect(await stateOf(recent)).toBe("ACTIVE");
  });

  it("keeps an idle session that is preparing a report", async () => {
    h = harness();
    h.stubs.preparation.behaviour = async () => ({ ok: true, value: { preparing: true } });
    const sessionId = await h.start();
    h.jump(IDLE_LIMIT_MS + 1);
    await sweepRuns(1);
    expect(await stateOf(sessionId)).toBe("ACTIVE");
  });

  it("touchActivity resets the idle time", async () => {
    h = harness();
    const sessionId = await h.start();
    h.jump(IDLE_LIMIT_MS - 1_000);
    expect(await h.unit.service.touchActivity(sessionId)).toEqual(okVoid());
    h.jump(2_000);
    await sweepRuns(1);
    expect(await stateOf(sessionId)).toBe("ACTIVE");
  });

  it("catches up sessions from a skipped run in one run", async () => {
    h = harness();
    const first = await h.start();
    h.jump(2 * 60 * S);
    const second = await h.start();
    // The run that would have caught `first` alone was skipped; the next one gets both.
    h.jump(IDLE_LIMIT_MS + 60 * S);
    await sweepRuns(1);
    expect([await stateOf(first), await stateOf(second)]).toEqual(["ENDED", "ENDED"]);
  });

  it("resumes an ENDING session without asking confirmed owners again", async () => {
    h = harness();
    const intake = h.stubs.owners["document-intake"];
    intake.behaviour = "fail";
    const sessionId = await h.start();
    await settle(h, h.unit.service.endSession({ sessionId, reason: "idle" }));
    expect(await stateOf(sessionId)).toBe("ENDING");
    const attemptsSoFar = intake.calls;
    const billAnalysis = h.stubs.owners["bill-analysis"].calls;
    intake.behaviour = "ok";
    await h.advance(10 * 60 * S);
    await sweepRuns(2);
    expect(await stateOf(sessionId)).toBe("ENDED");
    expect(intake.calls).toBe(attemptsSoFar + 1);
    expect(h.stubs.owners["bill-analysis"].calls).toBe(billAnalysis);
    expect(h.stubs.cancel.calls).toBe(1);
  });
});

// Moved from document-intake's stand-in tests (tests/unit/document-intake/contracts/contracts.test.ts,
// "SessionLiveness stand-in" and "BetaConsentLookup stand-in"; CN-DI4) with the stand-ins.
describe("SessionLiveness and BetaConsentLookup against the real unit (CN-DI4)", () => {
  it("answers live for ACTIVE, and ended only on a positive read of ENDING or no row", async () => {
    h = harness();
    const active = await h.start();
    const ending = await h.start();
    await h.memory.markEnding(ending, { reason: "idle", now: Date.now() });
    const ended = await h.start();
    await settle(h, h.unit.service.discardEverything(ended));
    const answers = [
      await h.unit.liveness.isLive(active),
      await h.unit.liveness.isLive(ending),
      await h.unit.liveness.isLive(ended),
    ];
    expect(answers).toEqual([
      { ok: true, value: "live" },
      { ok: true, value: "ended" },
      { ok: true, value: "ended" },
    ]);
  });

  it("answers unavailable on a bad ID, never ended", async () => {
    h = harness();
    expect(await h.unit.liveness.isLive("bad" as SessionId)).toEqual({
      ok: true,
      value: "unavailable",
    });
  });

  it("answers null while the beta switch is off, and refuses a malformed session ID", async () => {
    h = harness();
    const sessionId = await h.start();
    expect(await h.unit.betaConsent.betaConsentFor(sessionId)).toEqual({ ok: true, value: null });
    expect(codeOf(await h.unit.betaConsent.betaConsentFor("x" as SessionId))).toBe(
      "VALIDATION_FAILED",
    );
  });
});
