// Step 8: the gates (W6; BR4.1, BR9.1), the backoff (R-16) and the ending decisions (W11; BR6.3 to
// BR6.6).
import type { EndingProgress } from "@/contracts/types/shapes";
import { deletionList } from "@/contracts/server/registry/sessionKeyed";
import {
  nextCancelAttemptAt,
  nextOwnerAttemptAt,
  waitAfterFailure,
} from "@/units/session-privacy/model/backoff";
import {
  afterStoreAttempt,
  consentedRecordDecision,
  deleted,
  deletionOwners,
  nextStep,
  ownerAlertDue,
  pendingOwners,
} from "@/units/session-privacy/model/ending";
import { allGatesPassed, consentPassed, gatesFrom } from "@/units/session-privacy/model/gates";
import { sessionPrivacySettings } from "@/units/session-privacy/settings";

describe("gates", () => {
  it("are all closed before any answer, with the beta answered while its switch is off", () => {
    expect(gatesFrom({ betaEnabled: false })).toEqual({
      noticeShown: false,
      processingConsent: false,
      declarationsComplete: false,
      betaAnswered: true,
    });
    expect(gatesFrom({ betaEnabled: true }).betaAnswered).toBe(false);
  });

  it("need the beta answer with the switch on, and never with it off", () => {
    const consent = { processingConsent: "given" as const, betaAnswered: false };
    const on = gatesFrom({ consent, declarationComplete: true, betaEnabled: true });
    const off = gatesFrom({ consent, declarationComplete: true, betaEnabled: false });
    expect([allGatesPassed(on), allGatesPassed(off)]).toEqual([false, true]);
    const answered = gatesFrom({
      consent: { ...consent, betaAnswered: true },
      declarationComplete: true,
      betaEnabled: true,
    });
    expect(allGatesPassed(answered)).toBe(true);
  });

  it("close on a decline and on an incomplete declaration", () => {
    const declined = gatesFrom({
      consent: { processingConsent: "declined", betaAnswered: true },
      declarationComplete: true,
      betaEnabled: false,
    });
    expect([declined.noticeShown, consentPassed(declined), allGatesPassed(declined)]).toEqual([
      true,
      false,
      false,
    ]);
    const incomplete = gatesFrom({
      consent: { processingConsent: "given", betaAnswered: true },
      declarationComplete: false,
      betaEnabled: false,
    });
    expect([consentPassed(incomplete), allGatesPassed(incomplete)]).toEqual([true, false]);
  });
});

describe("backoff (R-16)", () => {
  const real = sessionPrivacySettings(1);
  const fast = sessionPrivacySettings(0.1);

  it.each([
    [1, 1_000],
    [2, 2_000],
    [3, 4_000],
    [4, 8_000],
    [5, 16_000],
    [6, 60_000],
    [9, 60_000],
  ])("waits %i failures -> %i ms, and a tenth of it at 1/10", (failures, ms) => {
    expect(waitAfterFailure(failures, real)).toBe(ms);
    expect(waitAfterFailure(failures, fast)).toBe(ms / 10);
  });

  it("sets next_attempt_at after a failed cancel and after the 6th owner attempt", () => {
    const now = Date.UTC(2026, 11, 27);
    expect(nextCancelAttemptAt(now, 1, real)).toBe(now + 1_000);
    expect(nextCancelAttemptAt(now, 6, real)).toBe(now + 60_000);
    expect(nextOwnerAttemptAt(now, 6, real)).toBe(now + 60_000);
    expect(nextOwnerAttemptAt(now, 3, fast)).toBe(now + 400);
  });

  it("refuses a failure count below 1", () => {
    for (const n of [0, -1, 1.5]) expect(() => waitAfterFailure(n, real)).toThrow(RangeError);
  });
});

describe("the ending", () => {
  const progress = (patch: Partial<EndingProgress> = {}): EndingProgress => ({
    reason: "finished",
    jobCancelled: false,
    consentedRecordStep: "pending",
    ownersConfirmed: [],
    endingSince: "2026-12-27T09:00:00.000Z",
    ...patch,
  });

  it("takes its owners from the registry's deletion list", () => {
    expect(deletionOwners()).toEqual(deletionList());
    expect(deletionOwners()).not.toContain("session-privacy");
  });

  it("is deleted only when every owner confirmed; one missing owner is not deleted", () => {
    const all = deletionOwners();
    expect(deleted(progress({ ownersConfirmed: all }))).toBe(true);
    const missing = all.slice(1);
    expect(deleted(progress({ ownersConfirmed: missing }))).toBe(false);
    expect(pendingOwners(progress({ ownersConfirmed: missing }))).toEqual([all[0]]);
  });

  it("runs its steps in order and never repeats a finished one", () => {
    const all = deletionOwners();
    expect(nextStep(progress())).toBe("cancel-job");
    expect(nextStep(progress({ jobCancelled: true }))).toBe("consented-record");
    expect(nextStep(progress({ jobCancelled: true, consentedRecordStep: "dropped" }))).toBe(
      "owners-delete",
    );
    expect(
      nextStep(
        progress({ jobCancelled: true, consentedRecordStep: "stored", ownersConfirmed: all }),
      ),
    ).toBe("own-entries");
    // Owners are never asked before the job is cancelled (contracts BR5.7).
    expect(nextStep(progress({ consentedRecordStep: "not-needed", ownersConfirmed: [] }))).toBe(
      "cancel-job",
    );
  });

  it("decides the consented record: not-needed, attempt, or dropped at 4", () => {
    const base = {
      reason: "finished" as const,
      discardRequested: false,
      storageConsent: "yes" as const,
    };
    expect(consentedRecordDecision({ ...base, attempts: 0 })).toBe("attempt");
    expect(consentedRecordDecision({ ...base, attempts: 3 })).toBe("attempt");
    expect(consentedRecordDecision({ ...base, attempts: 4 })).toBe("dropped");
    expect(consentedRecordDecision({ ...base, reason: "discarded", attempts: 0 })).toBe(
      "not-needed",
    );
    expect(consentedRecordDecision({ ...base, discardRequested: true, attempts: 0 })).toBe(
      "not-needed",
    );
    for (const storageConsent of ["no", "unanswered"] as const) {
      expect(consentedRecordDecision({ ...base, storageConsent, attempts: 0 })).toBe("not-needed");
    }
    expect(consentedRecordDecision({ ...base, reason: "idle", attempts: 1 })).toBe("attempt");
  });

  it("reads a store attempt's answer, and raises the owner alert once at the 6th failure", () => {
    expect(afterStoreAttempt({ ok: true, stored: true }, 1)).toBe("stored");
    expect(afterStoreAttempt({ ok: true, stored: false, reason: "nothing-to-store" }, 1)).toBe(
      "not-needed",
    );
    expect(afterStoreAttempt({ ok: false }, 3)).toBe("pending");
    expect(afterStoreAttempt({ ok: false }, 4)).toBe("dropped");
    expect([ownerAlertDue(5, false), ownerAlertDue(6, false), ownerAlertDue(7, true)]).toEqual([
      false,
      true,
      false,
    ]);
  });
});
