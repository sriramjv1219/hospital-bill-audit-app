// feedback-insights plan Step 12: the C12 facade with the real bill-analysis and findings-report
// units on a synthetic bill (W1 to W4, functional spec section 10), and NFR1.3: with the feedback
// stores failing, the check, report and letters still work. Synthetic data only.
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { newId } from "@/contracts/server/ids/newId";
import { LETTER_TYPES } from "@/contracts/server/schemas/reportContent";
import { openSession, reportOf, type TestContainer } from "@/tests/unit/contracts/harness/standIns";
import { realUnitsContainer, reportedSession } from "./realUnits";

const code = (result: { ok: boolean; error?: { code: string } }) =>
  result.ok ? "ok" : result.error?.code;

let env: TestContainer;
let snapshot: RuleSnapshot;
afterEach(() => env.cleanup());

describe("the C12 facade with the real units", () => {
  beforeEach(async () => {
    ({ env, snapshot } = await realUnitsContainer());
  });

  it("is wired in the container in place of the stand-in, with the five entities", () => {
    const fi = env.c.feedbackInsights;
    expect([...fi.listSessionKeyedEntities()].sort()).toEqual([
      "FeedbackRateCount",
      "FindingRating",
      "InterestClickFlag",
      "PlanAnswer",
      "RecordWriteToken",
    ]);
    expect(fi.deletionJob).toMatchObject({
      name: "consented-record-deletion",
      intervalSeconds: 60,
      schedule: "every minute",
    });
    expect(env.c.owners["feedback-insights"]).toBe(fi);
  });

  it("W1: rates and clears a finding of the session's own report", async () => {
    const fi = env.c.feedbackInsights;
    const { sessionId, findingIds } = await reportedSession(env, snapshot);
    expect(findingIds.length).toBeGreaterThan(0);
    const findingId = findingIds[0];
    expect(
      code(
        await fi.rateFinding({
          sessionId,
          findingId,
          rating: "wrong",
          fixedReason: "amount-wrong",
        }),
      ),
    ).toBe("ok");
    expect(code(await fi.rateFinding({ sessionId, findingId, rating: "helpful" }))).toBe("ok");
    expect(code(await fi.clearRating({ sessionId, findingId }))).toBe("ok");
    expect(code(await fi.clearRating({ sessionId, findingId }))).toBe("ok");
  });

  it("W1: refuses a reason of the wrong rating, and another session's finding is NOT_FOUND", async () => {
    const fi = env.c.feedbackInsights;
    const own = await reportedSession(env, snapshot);
    const other = await openSession(env.c);
    expect(
      code(
        await fi.rateFinding({
          sessionId: own.sessionId,
          findingId: own.findingIds[0],
          rating: "helpful",
          fixedReason: "too-small",
        }),
      ),
    ).toBe("VALIDATION_FAILED");
    expect(
      code(
        await fi.rateFinding({ sessionId: other, findingId: own.findingIds[0], rating: "helpful" }),
      ),
    ).toBe("NOT_FOUND");
    expect(code(await fi.clearRating({ sessionId: other, findingId: own.findingIds[0] }))).toBe(
      "NOT_FOUND",
    );
    expect(
      code(
        await fi.rateFinding({
          sessionId: own.sessionId,
          findingId: newId("FindingId"),
          rating: "helpful",
        }),
      ),
    ).toBe("NOT_FOUND");
  });

  it("W2: records a plan answer with no report, and refuses an unknown code", async () => {
    const fi = env.c.feedbackInsights;
    const sessionId = await openSession(env.c);
    expect(code(await fi.recordPlan({ sessionId, answer: "talk-to-billing-desk" }))).toBe("ok");
    expect(code(await fi.recordPlan({ sessionId, answer: "pay-as-billed" }))).toBe("ok");
    expect(code(await fi.recordPlan({ sessionId, answer: "dont-pay" } as never))).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(await fi.recordPlan({ sessionId: "x", answer: "not-decided" } as never))).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("W3: counts a confirmed cashless case once; a case with no payment mode and no case are not counted", async () => {
    const fi = env.c.feedbackInsights;
    const { sessionId } = await reportedSession(env, snapshot);
    expect(await fi.addInsuranceInterest(sessionId)).toEqual({
      ok: true,
      value: { counted: false },
    });
    const confirmed = await env.c.billAnalysis.applyCaseConfirmation({
      sessionId,
      fields: { paymentMode: "cashless" },
    });
    expect(confirmed.ok).toBe(true);
    expect(await fi.addInsuranceInterest(sessionId)).toEqual({
      ok: true,
      value: { counted: true },
    });
    expect(await fi.addInsuranceInterest(sessionId)).toEqual({
      ok: true,
      value: { counted: false },
    });
    const noCase = await openSession(env.c);
    expect(await fi.addInsuranceInterest(noCase)).toEqual({ ok: true, value: { counted: false } });
    expect(code(await fi.addInsuranceInterest("x" as never))).toBe("VALIDATION_FAILED");
  });

  it("W4: deletes the session's feedback once deletion starts, refuses later writes and repeats safely", async () => {
    const fi = env.c.feedbackInsights;
    const { sessionId, findingIds } = await reportedSession(env, snapshot);
    await fi.rateFinding({ sessionId, findingId: findingIds[0], rating: "helpful" });
    await fi.recordPlan({ sessionId, answer: "not-decided" });
    expect(await fi.deleteSessionData(sessionId)).toEqual({ ok: true, value: { deleted: true } });
    expect(
      code(await fi.rateFinding({ sessionId, findingId: findingIds[0], rating: "helpful" })),
    ).toBe("SESSION_INVALID");
    expect(code(await fi.recordPlan({ sessionId, answer: "not-decided" }))).toBe("SESSION_INVALID");
    expect(await fi.deleteSessionData(sessionId)).toEqual({ ok: true, value: { deleted: true } });
    expect(code(await fi.deleteSessionData("x" as never))).toBe("VALIDATION_FAILED");
  });

  it("W4: ending the session through session-privacy deletes the feedback (C6 owner)", async () => {
    const fi = env.c.feedbackInsights;
    const sessionId = await openSession(env.c);
    await fi.recordPlan({ sessionId, answer: "not-decided" });
    const ended = await env.c.sessionPrivacy.discardEverything(sessionId);
    expect(ended.ok).toBe(true);
    expect(code(await fi.recordPlan({ sessionId, answer: "not-decided" }))).toBe("SESSION_INVALID");
  });

  it("wires the consented record, the quality view and the deletion job (plan Step 18)", async () => {
    const fi = env.c.feedbackInsights;
    const sessionId = await openSession(env.c);
    expect(await fi.storeConsentedRecord(sessionId)).toEqual({
      ok: true,
      value: { stored: false, reason: "nothing-to-store" },
    });
    expect(code(await fi.storeConsentedRecord("x" as never))).toBe("VALIDATION_FAILED");
    const view = await fi.groupedRatings();
    expect(view.ok && view.value).toEqual({
      threshold: 5,
      totalRecords: 0,
      groups: [],
      other: { records: 0 },
    });
    expect(await fi.deletionJob.run()).toEqual({ ok: true, value: { processed: 0 } });
  });
});

describe("NFR1.3: the feedback stores down", () => {
  let healthy: TestContainer;
  let healthySnapshot: RuleSnapshot;
  beforeEach(async () => {
    ({ env, snapshot } = await realUnitsContainer({
      feedbackStoreFault: () => "STORE_UNAVAILABLE",
    }));
    ({ env: healthy, snapshot: healthySnapshot } = await realUnitsContainer());
  });
  afterEach(() => healthy.cleanup());

  /** The check, the report and every letter's answer, as codes and shapes only. */
  async function checkReportAndLetters(c: TestContainer, pinned: RuleSnapshot) {
    const { sessionId, findingIds } = await reportedSession(c, pinned, "final-bill-p1");
    const report = await reportOf(c.c, sessionId);
    const letters: string[] = [];
    for (const letterType of LETTER_TYPES) {
      const letter = await c.c.findingsReport.generateLetter({ sessionId, letterType });
      letters.push(`${letterType}:${letter.ok ? "ok" : letter.error.code}`);
    }
    return {
      sessionId,
      findingIds,
      summary: {
        findings: findingIds.length,
        report: report.ok ? report.value.purpose : report.error.code,
        letters,
      },
    };
  }

  it("the check, the report and the letters answer exactly as with the stores up; feedback calls fail", async () => {
    const down = await checkReportAndLetters(env, snapshot);
    const up = await checkReportAndLetters(healthy, healthySnapshot);
    expect(down.summary).toEqual(up.summary);
    expect(down.summary.findings).toBeGreaterThan(0);
    expect(down.summary.report).toBe("full");
    const { sessionId, findingIds } = down;
    const fi = env.c.feedbackInsights;
    await env.c.billAnalysis.applyCaseConfirmation({
      sessionId,
      fields: { paymentMode: "cashless" },
    });
    const failed = [
      await fi.rateFinding({ sessionId, findingId: findingIds[0], rating: "helpful" }),
      await fi.clearRating({ sessionId, findingId: findingIds[0] }),
      await fi.recordPlan({ sessionId, answer: "not-decided" }),
      await fi.addInsuranceInterest(sessionId),
      await env.c.feedbackRateLimiter.check(sessionId),
    ];
    for (const result of failed) expect(["STORE_UNAVAILABLE", "INTERNAL"]).toContain(code(result));
  });
});
