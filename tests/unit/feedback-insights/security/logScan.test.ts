// The log scan (plan Step 19; NFR7.6, NFR8.1, NFR18.4; BR8.1, BR8.2). Runs the unit's scenarios
// (ratings, plan answers, the Insurance Check, the consented record with its failures, session
// deletion, the deletion job and the quality view) and checks every line written: only listed
// events, steps and reason codes, and no session ID, record ID, token, stored time or canary.
// Synthetic data only.
import { LOG_EVENTS, LOG_STEPS } from "@/contracts/server/log/events";
import { createDeletionJob } from "@/units/feedback-insights/deletion/deletionJob";
import { RECORD_RETENTION_MS } from "@/units/feedback-insights/model/record";
import { createQualityViewQuery } from "@/units/feedback-insights/quality/qualityViewQuery";
import { SESSION_ROW_KEY } from "@/units/feedback-insights/session/sessionFeedbackStore";
import { FEEDBACK_REASON_CODES } from "@/units/feedback-insights/telemetry/labels";
import { captureLogs, type CapturedLogs } from "@/tests/unit/contracts/harness/logCapture";
import { caseWith } from "@/tests/unit/feedback-insights/logicHarness";
import { consentSetup } from "@/tests/unit/feedback-insights/consent/consentHarness";
import { CANARIES } from "@/tests/unit/feedback-insights/record/syntheticExtracts";

let logs: CapturedLogs;
beforeEach(() => {
  jest.useFakeTimers({ now: Date.UTC(2026, 2, 6, 14, 59, 59) });
  logs = captureLogs();
});
afterEach(() => {
  logs.stop();
  jest.useRealTimers();
});

describe("the log scan over the unit's scenarios", () => {
  it("writes only listed events, steps and codes, and no ID, stored time or canary", async () => {
    let storeDown = false;
    const t = consentSetup({
      recordFault: (op) => (storeDown && op !== "clockOffset" ? "STORE_UNAVAILABLE" : undefined),
    });
    const sessionIds: string[] = [];

    // S1, S2, S3: ratings, a refused rating and a plan answer; the Insurance Check.
    const a = t.consentedSession(3);
    sessionIds.push(a.sessionId);
    await t.feedback.rateFinding({
      sessionId: a.sessionId,
      findingId: a.findingIds[0],
      rating: "wrong",
      fixedReason: "amount-wrong",
    });
    await t.feedback.rateFinding({
      sessionId: a.sessionId,
      findingId: a.findingIds[1],
      rating: "helpful",
      fixedReason: "too-small" as never,
    });
    await t.feedback.clearRating({ sessionId: a.sessionId, findingId: a.findingIds[2] });
    await t.feedback.recordPlan({ sessionId: a.sessionId, answer: "talk-to-billing-desk" });
    t.setCase(a.sessionId, caseWith("cashless"));
    await t.insurance.addInsuranceInterest(a.sessionId);
    for (let i = 0; i < 62; i += 1) await t.limiter.check(a.sessionId);

    // S5: a stored record; S9 and S8: a failed store; S17: nothing to store.
    await t.writer.storeConsentedRecord(a.sessionId);
    const b = t.consentedSession(1);
    sessionIds.push(b.sessionId);
    storeDown = true;
    await t.writer.storeConsentedRecord(b.sessionId);
    storeDown = false;
    t.failCase("INTERNAL");
    await t.writer.storeConsentedRecord(b.sessionId);
    t.failCase(undefined);
    const c = t.session(1);
    sessionIds.push(c.sessionId);
    await t.writer.storeConsentedRecord(c.sessionId);

    // S19, S20: deletion, then a late attempt.
    for (const id of [a.sessionId, b.sessionId, c.sessionId]) {
      const deleting = t.deleter.deleteSessionData(id as never);
      await jest.advanceTimersByTimeAsync(0);
      await deleting;
    }
    await t.writer.storeConsentedRecord(a.sessionId);

    // S10, S11: the deletion job, succeeding and failing; the quality view, both ways.
    const job = createDeletionJob({ deletion: t.records, clock: { now: () => Date.now() } });
    const quality = createQualityViewQuery({ reader: t.records, clock: { now: () => Date.now() } });
    await quality.groupedRatings();
    jest.setSystemTime(Date.now() + RECORD_RETENTION_MS);
    await job.run();
    storeDown = true;
    await job.run();
    await quality.groupedRatings();
    storeDown = false;

    const tokenIds = t.recordWriter.storeRecord.mock.calls.map((call) => call[0].recordId);
    expect(tokenIds.length).toBeGreaterThan(0);
    const tokens = await t.sessions.token.find(a.sessionId, SESSION_ROW_KEY);
    expect(tokens.ok).toBe(true);

    const lines = logs.lines();
    expect(lines.length).toBeGreaterThan(5);
    const events = new Set(Object.keys(LOG_EVENTS));
    const steps = new Set<string>(LOG_STEPS);
    const reasons = new Set<string>(FEEDBACK_REASON_CODES);
    for (const line of lines) {
      expect(events.has(String(line.event))).toBe(true);
      if (line.step !== undefined) expect(steps.has(String(line.step))).toBe(true);
      if (line.reasonCode !== undefined) expect(reasons.has(String(line.reasonCode))).toBe(true);
    }
    expect(lines.some((l) => l.reasonCode === "write-failed")).toBe(true);
    expect(lines.some((l) => l.reasonCode === "extract-failed")).toBe(true);
    expect(lines.some((l) => l.reasonCode === "deletion-failed")).toBe(true);
    expect(lines.some((l) => l.event === "record-store.gauges")).toBe(true);
    expect(lines.some((l) => l.event === "feedback.call")).toBe(true);

    const raw = logs.raw();
    for (const id of [...sessionIds, ...tokenIds]) expect(raw).not.toContain(id);
    for (const canary of CANARIES) expect(raw).not.toContain(canary);
    for (const word of ["storedHour", "deleteBy", "recordId", "2026-03-06T14:00", "amount-wrong"]) {
      expect(raw).not.toContain(word);
    }
    expect(raw).not.toContain("talk-to-billing-desk");
  });
});
