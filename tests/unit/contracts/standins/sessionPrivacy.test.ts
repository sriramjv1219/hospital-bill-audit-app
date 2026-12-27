// Step 10: session-privacy stand-in behaviour (C7; BR5.2, BR5.6, BR5.7, BR5.10, BR6.3).
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { SessionDataOwner } from "@/contracts/types/interfaces/c6";
import type { RecordConsentInput } from "@/contracts/types/interfaces/units";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { deletionList, type DeletionOwner } from "@/contracts/server/registry/sessionKeyed";
import { IDLE_LIMIT_MS, SessionPrivacyStandIn } from "@/contracts/standins/sessionPrivacy";
import { TEXT_VERSIONS } from "@/text/catalogue";
import { captureLogs, type CapturedLogs } from "../harness/logCapture";
import { FAST_OWNER_POLICY } from "../harness/standIns";

interface Fakes {
  sp: SessionPrivacyStandIn;
  deleteCalls: Record<DeletionOwner, number>;
  cancelCalls: SessionId[];
  preparing: Set<string>;
  failOwner: { owner?: DeletionOwner; times: number };
}

function build(): Fakes {
  const deleteCalls = Object.fromEntries(deletionList().map((o) => [o, 0])) as Record<
    DeletionOwner,
    number
  >;
  const failOwner: Fakes["failOwner"] = { times: 0 };
  const cancelCalls: SessionId[] = [];
  const preparing = new Set<string>();
  const owners = Object.fromEntries(
    deletionList().map((owner): [DeletionOwner, SessionDataOwner] => [
      owner,
      {
        deleteSessionData: async (): Promise<Result<{ deleted: true }>> => {
          deleteCalls[owner] += 1;
          if (failOwner.owner === owner && failOwner.times > 0) {
            failOwner.times -= 1;
            return fail("STORE_UNAVAILABLE", "synthetic store outage");
          }
          return ok({ deleted: true });
        },
        listSessionKeyedEntities: () => [],
      },
    ]),
  ) as Record<DeletionOwner, SessionDataOwner>;
  const sp = new SessionPrivacyStandIn({
    owners,
    ownerDeletionPolicy: FAST_OWNER_POLICY,
    caseProcessing: {
      cancel: async (sessionId) => (cancelCalls.push(sessionId), okVoid()),
      isPreparing: async (sessionId) => ok(preparing.has(sessionId)),
    },
  });
  return { sp, deleteCalls, cancelCalls, preparing, failOwner };
}

function consent(
  sessionId: SessionId,
  patch: Partial<Omit<RecordConsentInput, "sessionId">> = {},
): RecordConsentInput {
  return {
    sessionId,
    noticeShown: true,
    processingConsent: true,
    noticeVersion: TEXT_VERSIONS.notice,
    consentWordingVersion: TEXT_VERSIONS.consentWording,
    ...patch,
  };
}

async function start(sp: SessionPrivacyStandIn): Promise<SessionId> {
  const started = await sp.startSession();
  if (!started.ok) throw new Error("start failed");
  return started.value.sessionId;
}

describe("session-privacy stand-in", () => {
  let logs: CapturedLogs;
  beforeEach(() => (logs = captureLogs()));
  afterEach(() => {
    logs.stop();
    jest.useRealTimers();
  });

  describe("startSession and resolveSession", () => {
    it("starts a new session with a random SessionId and closed gates", async () => {
      const { sp } = build();
      const started = await sp.startSession();
      expect(started).toEqual({
        ok: true,
        value: { sessionId: expect.stringMatching(/^ses_/), isNew: true },
      });
      const sessionId = started.ok ? started.value.sessionId : ("" as SessionId);
      expect(await sp.resolveSession({ cookieValue: sessionId })).toEqual({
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
      const { sp } = build();
      const sessionId = await start(sp);
      expect(await sp.startSession({ cookieValue: sessionId })).toEqual({
        ok: true,
        value: { sessionId, isNew: false },
      });
    });

    it("starts a new session when the cookie is for an ended session or is garbage", async () => {
      const { sp } = build();
      const sessionId = await start(sp);
      await sp.discardEverything(sessionId);
      const again = await sp.startSession({ cookieValue: sessionId });
      expect(again.ok && again.value.isNew).toBe(true);
      const garbage = await sp.startSession({ cookieValue: "not-a-session" });
      expect(garbage.ok && garbage.value.isNew).toBe(true);
    });

    it("answers SESSION_INVALID for a missing, malformed or ended session", async () => {
      const { sp } = build();
      const sessionId = await start(sp);
      await sp.endSession({ sessionId, reason: "finished" });
      for (const cookieValue of [sessionId, "ses_unknown", "x"]) {
        const resolved = await sp.resolveSession({ cookieValue });
        expect(resolved.ok ? "" : resolved.error.code).toBe("SESSION_INVALID");
      }
    });
  });

  describe("consent and declarations", () => {
    it("records notice and processing consent, and a decline", async () => {
      const { sp } = build();
      const sessionId = await start(sp);
      expect(await sp.recordConsent(consent(sessionId, { processingConsent: false }))).toEqual(
        okVoid(),
      );
      let gates = await sp.resolveSession({ cookieValue: sessionId });
      expect(gates.ok && gates.value.gates.processingConsent).toBe(false);
      await sp.recordConsent(consent(sessionId));
      gates = await sp.resolveSession({ cookieValue: sessionId });
      expect(gates.ok && gates.value.gates).toEqual({
        noticeShown: true,
        processingConsent: true,
        declarationsComplete: false,
        betaAnswered: true,
      });
    });

    it("refuses consent given without the notice, or with an unknown text version", async () => {
      const { sp } = build();
      const sessionId = await start(sp);
      const codes = [
        await sp.recordConsent(consent(sessionId, { noticeShown: false })),
        await sp.recordConsent(consent(sessionId, { noticeVersion: "notice-1999-01-01" })),
        await sp.recordConsent(consent(sessionId, { consentWordingVersion: "consent-old" })),
      ].map((r) => (r.ok ? "OK" : r.error.code));
      expect(codes).toEqual(["VALIDATION_FAILED", "VALIDATION_FAILED", "VALIDATION_FAILED"]);
      const gates = await sp.resolveSession({ cookieValue: sessionId });
      expect(gates.ok && gates.value.gates.processingConsent).toBe(false);
    });

    it.each([
      [{ relationship: "self", authorisedToShare: true }, "OK"],
      [
        {
          relationship: "parent",
          authorisedToShare: true,
          patientIsMinor: false,
          adultDeclaration: "patient-agrees",
        },
        "OK",
      ],
      [
        {
          relationship: "spouse",
          authorisedToShare: true,
          patientIsMinor: false,
          adultDeclaration: "patient-cannot-decide",
        },
        "OK",
      ],
      [
        {
          relationship: "parent",
          authorisedToShare: true,
          patientIsMinor: true,
          guardianDeclared: true,
        },
        "OK",
      ],
      [
        {
          relationship: "child",
          authorisedToShare: true,
          patientIsMinor: false,
          adultDeclaration: "patient-has-passed-away",
        },
        "OK",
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
      [
        { relationship: "self", authorisedToShare: true, patientIsMinor: false },
        "VALIDATION_FAILED",
      ],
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
      const { sp } = build();
      const sessionId = await start(sp);
      const result = await sp.recordDeclaration({ sessionId, ...declaration });
      expect(result.ok ? "OK" : result.error.code).toBe(expected);
      const gates = await sp.resolveSession({ cookieValue: sessionId });
      expect(gates.ok && gates.value.gates.declarationsComplete).toBe(expected === "OK");
    });

    it("answers patientDeceased only for a complete passed-away declaration", async () => {
      const { sp } = build();
      const sessionId = await start(sp);
      const deceased = async () => {
        const resolved = await sp.resolveSession({ cookieValue: sessionId });
        return resolved.ok && resolved.value.patientDeceased;
      };
      const adult = { sessionId, relationship: "child", patientIsMinor: false } as const;
      await sp.recordDeclaration({
        ...adult,
        authorisedToShare: false,
        adultDeclaration: "patient-has-passed-away",
      });
      expect(await deceased()).toBe(false);
      await sp.recordDeclaration({
        ...adult,
        authorisedToShare: true,
        adultDeclaration: "patient-has-passed-away",
      });
      expect(await deceased()).toBe(true);
      await sp.recordDeclaration({
        ...adult,
        authorisedToShare: true,
        adultDeclaration: "patient-agrees",
      });
      expect(await deceased()).toBe(false);
    });

    it("refuses every beta answer while the closed beta is off", async () => {
      const { sp } = build();
      const sessionId = await start(sp);
      const answer = await sp.recordBetaConsent({
        sessionId,
        agree: true,
        betaTextVersion: TEXT_VERSIONS.beta,
      });
      expect(answer.ok ? "OK" : answer.error.code).toBe("VALIDATION_FAILED");
    });

    it("locks the answers only once every gate is passed, then refuses changes", async () => {
      const { sp } = build();
      const sessionId = await start(sp);
      const early = await sp.lockAnswers(sessionId);
      expect(early.ok ? "OK" : early.error.code).toBe("GATE_NOT_PASSED");
      await sp.recordConsent(consent(sessionId));
      await sp.recordDeclaration({ sessionId, relationship: "self", authorisedToShare: true });
      expect(await sp.lockAnswers(sessionId)).toEqual(okVoid());
      expect(await sp.lockAnswers(sessionId)).toEqual(okVoid());
      const resolved = await sp.resolveSession({ cookieValue: sessionId });
      expect(resolved.ok && resolved.value.answersLocked).toBe(true);
      const codes = [
        await sp.recordConsent(consent(sessionId, { processingConsent: false })),
        await sp.recordDeclaration({ sessionId, relationship: "self", authorisedToShare: false }),
      ].map((r) => (r.ok ? "OK" : r.error.code));
      expect(codes).toEqual(["ANSWERS_LOCKED", "ANSWERS_LOCKED"]);
    });

    it("refuses consent, declarations and activity for an ended session", async () => {
      const { sp } = build();
      const sessionId = await start(sp);
      await sp.discardEverything(sessionId);
      const codes = [
        await sp.recordConsent(consent(sessionId)),
        await sp.recordDeclaration({ sessionId, relationship: "self", authorisedToShare: true }),
        await sp.recordBetaConsent({
          sessionId,
          agree: false,
          betaTextVersion: TEXT_VERSIONS.beta,
        }),
        await sp.lockAnswers(sessionId),
        await sp.touchActivity(sessionId),
      ].map((r) => (r.ok ? "OK" : r.error.code));
      expect(codes).toEqual(Array(5).fill("SESSION_INVALID"));
    });
  });

  describe("startSession with replaceExisting (CN-SP11)", () => {
    it("ends the cookie's session as discarded and says whether its deletion was confirmed", async () => {
      const { sp, cancelCalls } = build();
      const old = await start(sp);
      const replaced = await sp.startSession({ cookieValue: old, replaceExisting: true });
      expect(replaced).toEqual({
        ok: true,
        value: { sessionId: expect.stringMatching(/^ses_/), isNew: true, previousDeleted: true },
      });
      expect(replaced.ok && replaced.value.sessionId).not.toBe(old);
      expect(cancelCalls).toEqual([old]);
      expect(sp.sessionState(old)).toBe("ENDED");
    });
  });

  describe("endSession (functional-spec.md section 3)", () => {
    it.each(["finished", "idle", "discarded"] as const)(
      "ends a session for reason %s through every owner",
      async (reason) => {
        const { sp, deleteCalls, cancelCalls } = build();
        const sessionId = await start(sp);
        expect(await sp.endSession({ sessionId, reason })).toEqual({
          ok: true,
          value: { ending: true, deletionConfirmed: true },
        });
        expect(cancelCalls).toEqual([sessionId]);
        expect(deleteCalls).toEqual({
          "document-intake": 1,
          "bill-analysis": 1,
          "case-processing": 1,
          "findings-report": 1,
          "feedback-insights": 1,
        });
        expect(sp.sessionState(sessionId)).toBe("ENDED");
      },
    );

    it("answers SESSION_INVALID for a session it does not hold", async () => {
      const { sp } = build();
      const result = await sp.endSession({
        sessionId: "ses_AAAAAAAAAAAAAAAAAAAAAA" as SessionId,
        reason: "finished",
      });
      expect(result.ok ? "" : result.error.code).toBe("SESSION_INVALID");
    });

    it("keeps a session ENDING with recorded progress and an alert when an owner never confirms (BR5.6)", async () => {
      const { sp, failOwner } = build();
      failOwner.owner = "findings-report";
      failOwner.times = 100;
      const sessionId = await start(sp);
      await sp.endSession({ sessionId, reason: "finished" });
      expect(sp.sessionState(sessionId)).toBe("ENDING");
      expect(sp.endingProgress(sessionId)).toEqual({
        reason: "finished",
        jobCancelled: true,
        consentedRecordStep: "not-needed",
        ownersConfirmed: expect.arrayContaining([
          "document-intake",
          "bill-analysis",
          "case-processing",
          "feedback-insights",
        ]),
        endingSince: expect.stringMatching(/Z$/),
      });
      expect(sp.endingProgress(sessionId)?.ownersConfirmed).not.toContain("findings-report");
      expect(logs.alerts()).toEqual([
        expect.objectContaining({
          event: "alert.owner-delete-failed",
          step: "delete-findings-report",
        }),
      ]);
      const resolved = await sp.resolveSession({ cookieValue: sessionId });
      expect(resolved.ok).toBe(false);
    });

    it("discardEverything starts deletion with reason discarded", async () => {
      const { sp } = build();
      const sessionId = await start(sp);
      expect(await sp.discardEverything(sessionId)).toEqual({
        ok: true,
        value: { deletionStarted: true, deletionConfirmed: true },
      });
      expect(sp.sessionState(sessionId)).toBe("ENDED");
    });
  });

  describe("idle sweep (BR5.10, BR6.3)", () => {
    it("is a 60-second ScheduledJob", () => {
      const { sp } = build();
      expect(sp.idleSweep).toEqual(
        expect.objectContaining({
          name: "session-idle-sweep",
          schedule: "every minute",
          intervalSeconds: 60,
        }),
      );
    });

    it("ends ACTIVE sessions idle 30 minutes or more and keeps the others", async () => {
      jest.useFakeTimers({
        now: new Date("2026-11-15T10:00:00Z"),
        doNotFake: ["setTimeout", "setImmediate", "nextTick"],
      });
      const { sp } = build();
      const idle = await start(sp);
      jest.setSystemTime(Date.now() + 60_000);
      const recent = await start(sp);
      jest.setSystemTime(Date.now() + IDLE_LIMIT_MS - 60_000);
      expect(await sp.idleSweep.run()).toEqual(ok({ processed: 1 }));
      expect(sp.sessionState(idle)).toBe("ENDED");
      expect(sp.sessionState(recent)).toBe("ACTIVE");
    });

    it("keeps an idle session that is preparing a report", async () => {
      jest.useFakeTimers({
        now: new Date("2026-11-15T10:00:00Z"),
        doNotFake: ["setTimeout", "setImmediate", "nextTick"],
      });
      const { sp, preparing } = build();
      const sessionId = await start(sp);
      preparing.add(sessionId);
      jest.setSystemTime(Date.now() + IDLE_LIMIT_MS + 1);
      expect(await sp.idleSweep.run()).toEqual(ok({ processed: 0 }));
      expect(sp.sessionState(sessionId)).toBe("ACTIVE");
    });

    it("touchActivity resets the idle time", async () => {
      jest.useFakeTimers({
        now: new Date("2026-11-15T10:00:00Z"),
        doNotFake: ["setTimeout", "setImmediate", "nextTick"],
      });
      const { sp } = build();
      const sessionId = await start(sp);
      jest.setSystemTime(Date.now() + IDLE_LIMIT_MS - 1000);
      expect(await sp.touchActivity(sessionId)).toEqual(okVoid());
      jest.setSystemTime(Date.now() + 2000);
      await sp.idleSweep.run();
      expect(sp.sessionState(sessionId)).toBe("ACTIVE");
    });

    it("catches up sessions from a skipped run in one run", async () => {
      jest.useFakeTimers({
        now: new Date("2026-11-15T10:00:00Z"),
        doNotFake: ["setTimeout", "setImmediate", "nextTick"],
      });
      const { sp } = build();
      const first = await start(sp);
      jest.setSystemTime(Date.now() + 2 * 60_000);
      const second = await start(sp);
      // The run that would have caught `first` alone was skipped; the next one gets both.
      jest.setSystemTime(Date.now() + IDLE_LIMIT_MS + 60_000);
      expect(await sp.idleSweep.run()).toEqual(ok({ processed: 2 }));
      expect([sp.sessionState(first), sp.sessionState(second)]).toEqual(["ENDED", "ENDED"]);
    });

    it("resumes an ENDING session without asking confirmed owners again", async () => {
      const { sp, failOwner, deleteCalls, cancelCalls } = build();
      failOwner.owner = "document-intake";
      failOwner.times = 6; // every attempt of the first endSession
      const sessionId = await start(sp);
      await sp.endSession({ sessionId, reason: "idle" });
      expect(sp.sessionState(sessionId)).toBe("ENDING");
      expect(await sp.idleSweep.run()).toEqual(ok({ processed: 1 }));
      expect(sp.sessionState(sessionId)).toBe("ENDED");
      expect(deleteCalls["document-intake"]).toBe(7);
      expect(deleteCalls["bill-analysis"]).toBe(1);
      expect(cancelCalls).toEqual([sessionId]);
    });
  });

  it("leaves NOT_IMPLEMENTED operations as stand-ins", async () => {
    const { sp } = build();
    const sessionId = await start(sp);
    expect(await sp.recordStorageConsent({ sessionId, keep: true })).toEqual(
      fail("NOT_IMPLEMENTED", "stand-in"),
    );
    expect(await sp.idleStatus(sessionId)).toEqual(fail("NOT_IMPLEMENTED", "stand-in"));
  });
});
