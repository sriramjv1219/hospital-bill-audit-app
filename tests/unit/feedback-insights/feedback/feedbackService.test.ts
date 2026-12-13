// feedback-insights plan Step 10: ratings, clearing and the plan answer (functional spec W1, W2;
// S1 to S3, S13; BR1, BR2, BR4.1; NFR17.1; BR8.1). Synthetic data only.
import {
  PLAN_CHOICE_CODES,
  PLAN_CHOICES,
  RATING_REASONS,
} from "@/contracts/server/vocabulary/feedback";
import { SESSION_ROW_KEY } from "@/units/feedback-insights/session/sessionFeedbackStore";
import { checkWording } from "@/units/findings-report/checkWording";
import { captureLogs } from "@/tests/unit/contracts/harness/logCapture";
import { caseWith, setup } from "../logicHarness";

const code = (result: { ok: boolean; error?: { code: string } }) =>
  result.ok ? "ok" : result.error?.code;

describe("rateFinding and clearRating (W1)", () => {
  it("S1: two ratings of one finding leave one row with the second, reason included", async () => {
    const t = setup();
    const { sessionId, findingIds } = t.session();
    const findingId = findingIds[0];
    expect(
      code(
        await t.feedback.rateFinding({
          sessionId,
          findingId,
          rating: "wrong",
          fixedReason: "amount-wrong",
        }),
      ),
    ).toBe("ok");
    expect(code(await t.feedback.rateFinding({ sessionId, findingId, rating: "helpful" }))).toBe(
      "ok",
    );
    const rows = await t.sessions.ratings.list(sessionId);
    expect(rows).toEqual({ ok: true, value: [{ sessionId, findingId, rating: "helpful" }] });
  });

  it("S2: refuses helpful with too-small, a reason of the other rating and an unknown field, storing nothing", async () => {
    const t = setup();
    const { sessionId, findingIds } = t.session();
    const findingId = findingIds[0];
    const refused = [
      await t.feedback.rateFinding({
        sessionId,
        findingId,
        rating: "helpful",
        fixedReason: "too-small",
      }),
      await t.feedback.rateFinding({
        sessionId,
        findingId,
        rating: "wrong",
        fixedReason: "too-small",
      }),
      await t.feedback.rateFinding({ sessionId, findingId, rating: "great" } as never),
      await t.feedback.rateFinding({ sessionId, findingId, rating: "helpful", note: "x" } as never),
    ];
    expect(refused.map(code)).toEqual(Array(4).fill("VALIDATION_FAILED"));
    expect(t.store.rowCount(sessionId)).toBe(0);
    expect(t.findingsReport.consentedExtract).not.toHaveBeenCalled();
  });

  it("S3: another session's finding is NOT_FOUND, the same as an unknown ID and a session with no report", async () => {
    const t = setup();
    const a = t.session();
    const b = t.session();
    const other = await t.feedback.rateFinding({
      sessionId: a.sessionId,
      findingId: b.findingIds[0],
      rating: "helpful",
    });
    const unknown = await t.feedback.rateFinding({
      sessionId: a.sessionId,
      findingId: "fnd_000000000000000000000z" as never,
      rating: "helpful",
    });
    expect(other).toEqual(unknown);
    expect(code(other)).toBe("NOT_FOUND");
    t.failExtract("NOT_FOUND");
    expect(
      code(
        await t.feedback.rateFinding({
          sessionId: a.sessionId,
          findingId: a.findingIds[0],
          rating: "helpful",
        }),
      ),
    ).toBe("NOT_FOUND");
    expect(t.store.rowCount(a.sessionId)).toBe(0);
  });

  it("answers INTERNAL when the findings read fails, and writes nothing", async () => {
    const t = setup();
    const { sessionId, findingIds } = t.session();
    t.failExtract("STORE_UNAVAILABLE");
    expect(
      code(
        await t.feedback.rateFinding({ sessionId, findingId: findingIds[0], rating: "helpful" }),
      ),
    ).toBe("INTERNAL");
    expect(code(await t.feedback.clearRating({ sessionId, findingId: findingIds[0] }))).toBe(
      "INTERNAL",
    );
    expect(t.store.rowCount(sessionId)).toBe(0);
    expect(t.guard.inFlightCount(sessionId)).toBe(0);
  });

  it("clears a rating, and clearing an unrated finding also succeeds (BR1.5)", async () => {
    const t = setup();
    const { sessionId, findingIds } = t.session();
    await t.feedback.rateFinding({ sessionId, findingId: findingIds[0], rating: "not-helpful" });
    expect(code(await t.feedback.clearRating({ sessionId, findingId: findingIds[0] }))).toBe("ok");
    expect(code(await t.feedback.clearRating({ sessionId, findingId: findingIds[1] }))).toBe("ok");
    expect(t.store.rowCount(sessionId)).toBe(0);
    expect(code(await t.feedback.clearRating({ sessionId, findingId: "nope" } as never))).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("S13: a rating after deletion has started is SESSION_INVALID and no row reappears", async () => {
    const t = setup();
    const { sessionId, findingIds } = t.session();
    await t.feedback.rateFinding({ sessionId, findingId: findingIds[0], rating: "helpful" });
    expect(await t.deleter.deleteSessionData(sessionId)).toEqual({
      ok: true,
      value: { deleted: true },
    });
    const late = [
      await t.feedback.rateFinding({ sessionId, findingId: findingIds[1], rating: "helpful" }),
      await t.feedback.clearRating({ sessionId, findingId: findingIds[0] }),
      await t.feedback.recordPlan({ sessionId, answer: "not-decided" }),
    ];
    expect(late.map(code)).toEqual(Array(3).fill("SESSION_INVALID"));
    expect(t.store.rowCount(sessionId)).toBe(0);
  });

  it("refuses a write the store marker closed in another process, even when the local guard is open", async () => {
    const t = setup();
    const { sessionId, findingIds } = t.session();
    await t.store.markClosed(sessionId, { now: t.clock.now() });
    expect(
      code(
        await t.feedback.rateFinding({ sessionId, findingId: findingIds[0], rating: "helpful" }),
      ),
    ).toBe("SESSION_INVALID");
    expect(t.store.rowCount(sessionId)).toBe(0);
  });
});

describe("recordPlan (W2)", () => {
  it("accepts each of the five plan codes and keeps one row with the last", async () => {
    const t = setup();
    const { sessionId } = t.session(0);
    for (const answer of PLAN_CHOICE_CODES) {
      expect(code(await t.feedback.recordPlan({ sessionId, answer }))).toBe("ok");
    }
    expect(await t.sessions.plan.list(sessionId)).toEqual({
      ok: true,
      value: [{ sessionId, answer: "something-else" }],
    });
    expect((await t.sessions.plan.find(sessionId, SESSION_ROW_KEY)).ok).toBe(true);
  });

  it("refuses another value and an unknown field", async () => {
    const t = setup();
    const { sessionId } = t.session(0);
    expect(
      code(await t.feedback.recordPlan({ sessionId, answer: "withhold-payment" } as never)),
    ).toBe("VALIDATION_FAILED");
    expect(
      code(await t.feedback.recordPlan({ sessionId, answer: "not-decided", x: 1 } as never)),
    ).toBe("VALIDATION_FAILED");
    expect(t.store.rowCount(sessionId)).toBe(0);
  });

  it("needs no report", async () => {
    const t = setup();
    const { sessionId } = t.session(0);
    t.failExtract("NOT_FOUND");
    expect(code(await t.feedback.recordPlan({ sessionId, answer: "pay-as-billed" }))).toBe("ok");
    expect(t.findingsReport.consentedExtract).not.toHaveBeenCalled();
  });
});

describe("store down", () => {
  it("every feedback call answers the store failure or INTERNAL and writes nothing", async () => {
    const t = setup({ sessionFault: () => "STORE_UNAVAILABLE" });
    const { sessionId, findingIds } = t.session();
    t.setCase(sessionId, caseWith("cashless"));
    const results = [
      await t.feedback.rateFinding({ sessionId, findingId: findingIds[0], rating: "helpful" }),
      await t.feedback.clearRating({ sessionId, findingId: findingIds[0] }),
      await t.feedback.recordPlan({ sessionId, answer: "not-decided" }),
      await t.insurance.addInsuranceInterest(sessionId),
      await t.limiter.check(sessionId),
    ];
    for (const result of results) expect(["STORE_UNAVAILABLE", "INTERNAL"]).toContain(code(result));
    expect(t.store.rowCount(sessionId)).toBe(0);
    expect(await t.records.insuranceTotal()).toEqual({ ok: true, value: 0 });
  });

  it("a thrown fault inside a write answers INTERNAL and leaves the guard", async () => {
    const t = setup();
    const { sessionId, findingIds } = t.session();
    t.findingsReport.consentedExtract.mockRejectedValueOnce(new Error("boom"));
    expect(
      code(
        await t.feedback.rateFinding({ sessionId, findingId: findingIds[0], rating: "helpful" }),
      ),
    ).toBe("INTERNAL");
    expect(t.guard.inFlightCount(sessionId)).toBe(0);
  });
});

describe("wording and logs", () => {
  it("NFR17.1: every PlanChoice and RatingReason label passes findings-report's checkWording", () => {
    const labels = [...PLAN_CHOICES.map((c) => c.label), ...RATING_REASONS.map((r) => r.label)];
    expect(labels).toHaveLength(14);
    for (const label of labels) expect(checkWording(label)).toEqual({ passes: true, problems: [] });
  });

  it("BR8.1: no log line carries a session ID next to a rating, plan answer or reason code", async () => {
    const logs = captureLogs();
    try {
      const t = setup();
      const { sessionId, findingIds } = t.session();
      await t.feedback.rateFinding({
        sessionId,
        findingId: findingIds[0],
        rating: "wrong",
        fixedReason: "read-wrongly",
      });
      await t.feedback.recordPlan({ sessionId, answer: "talk-to-billing-desk" });
      await t.feedback.clearRating({ sessionId, findingId: findingIds[0] });
      await t.deleter.deleteSessionData(sessionId);
      for (const line of logs.raw().split("\n").filter(Boolean)) {
        if (!line.includes(sessionId)) continue;
        for (const value of ["wrong", "read-wrongly", "talk-to-billing-desk"]) {
          expect(line).not.toContain(value);
        }
      }
    } finally {
      logs.stop();
    }
  });
});
