// ConsentedRecordWriter tests (plan Step 19; functional spec W5; S8, S9, S17, S19, S20; BR4.1,
// BR5.9, BR5.10, BR5.15, BR8.2; NFR3.3; CN-34). Fake timers move both the timers and the clock.
// Synthetic data only.
import type { Result } from "@/contracts/types/errors";
import type { StoreConsentedRecordOutput } from "@/contracts/types/interfaces/units";
import {
  ATTEMPT_LIMIT_MS,
  EXTRACT_LIMIT_MS,
  STORE_CALL_LIMIT_MS,
  newRecordId,
} from "@/units/feedback-insights/consent/consentedRecordWriter";
import { SESSION_ROW_KEY } from "@/units/feedback-insights/session/sessionFeedbackStore";
import { RecordId } from "@/units/feedback-insights/model/record";
import { captureLogs, type CapturedLogs } from "@/tests/unit/contracts/harness/logCapture";
import { consentSetup } from "@/tests/unit/feedback-insights/consent/consentHarness";
import { lineView } from "@/tests/unit/feedback-insights/record/syntheticExtracts";
import { s5Input } from "@/tests/unit/feedback-insights/record/syntheticExtracts";

function code(result: Result<StoreConsentedRecordOutput>) {
  return result.ok ? "OK" : result.error.code;
}

let logs: CapturedLogs;
beforeEach(() => {
  jest.useFakeTimers({ now: Date.UTC(2026, 2, 6, 14, 59, 59) });
  logs = captureLogs();
});
afterEach(() => {
  logs.stop();
  jest.useRealTimers();
});

function failures() {
  return logs.lines().filter((l) => l.event === "unit.failure");
}

describe("ConsentedRecordWriter", () => {
  it("uses 10 s for the attempt, 5 s for each read and 8 s for each store call", () => {
    expect([ATTEMPT_LIMIT_MS, EXTRACT_LIMIT_MS, STORE_CALL_LIMIT_MS]).toEqual([
      10_000, 5_000, 8_000,
    ]);
    expect(RecordId.safeParse(newRecordId()).success).toBe(true);
    expect(newRecordId()).not.toBe(newRecordId());
  });

  it("stores one record with the session's answers and logs nothing on success (BR8.2)", async () => {
    const t = consentSetup();
    const { sessionId, findingIds } = t.consentedSession(2);
    await t.feedback.rateFinding({ sessionId, findingId: findingIds[1], rating: "helpful" });
    await t.feedback.recordPlan({ sessionId, answer: "pay-as-billed" });
    logs.stop();
    logs = captureLogs();
    expect(await t.writer.storeConsentedRecord(sessionId)).toEqual({
      ok: true,
      value: { stored: true },
    });
    const [record] = t.records.allRecords();
    expect(t.records.allRecords()).toHaveLength(1);
    expect(record.planAnswer).toBe("pay-as-billed");
    expect(record.findings.map((f) => f.rating)).toEqual([undefined, "helpful"]);
    expect(record.storedHour).toBe("2026-03-06T14:00:00.000Z");
    const token = await t.sessions.token.find(sessionId, SESSION_ROW_KEY);
    expect(token.ok && token.value?.recordId).toBe(record.recordId);
    expect(logs.lines()).toEqual([]);
    expect(t.guard.inFlightCount(sessionId)).toBe(0);
  });

  it("S17: a session with no case has nothing to store: no record, no token and no line", async () => {
    const t = consentSetup();
    const { sessionId } = t.session(1);
    expect(await t.writer.storeConsentedRecord(sessionId)).toEqual({
      ok: true,
      value: { stored: false, reason: "nothing-to-store" },
    });
    expect(t.records.allRecords()).toEqual([]);
    const token = await t.sessions.token.find(sessionId, SESSION_ROW_KEY);
    expect(token.ok && token.value).toBeUndefined();
    expect(logs.lines()).toEqual([]);
  });

  it("S8: four failing attempts each answer STORE_FAILED with unit.failure; no record", async () => {
    const t = consentSetup({
      recordFault: (op) => (op === "storeRecord" ? "STORE_UNAVAILABLE" : undefined),
    });
    const { sessionId } = t.consentedSession();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      expect(code(await t.writer.storeConsentedRecord(sessionId))).toBe("STORE_FAILED");
    }
    expect(t.records.allRecords()).toEqual([]);
    expect(failures()).toHaveLength(4);
    for (const line of failures()) {
      expect(line).toMatchObject({
        code: "STORE_FAILED",
        step: "consented-record",
        reasonCode: "write-failed",
      });
    }
  });

  it("S9: an attempt that committed but timed out is followed by one that answers stored", async () => {
    const t = consentSetup();
    const { sessionId } = t.consentedSession();
    t.slowStoreAnswer(STORE_CALL_LIMIT_MS + 1_000);
    const first = t.writer.storeConsentedRecord(sessionId);
    await jest.advanceTimersByTimeAsync(STORE_CALL_LIMIT_MS + 1);
    expect(code(await first)).toBe("STORE_FAILED");
    expect(t.records.allRecords()).toHaveLength(1);
    // The guard is still held until the slow store call settles.
    expect(t.guard.inFlightCount(sessionId)).toBe(1);
    await jest.advanceTimersByTimeAsync(1_000);
    expect(t.guard.inFlightCount(sessionId)).toBe(0);
    t.slowStoreAnswer(0);
    expect(await t.writer.storeConsentedRecord(sessionId)).toEqual({
      ok: true,
      value: { stored: true },
    });
    expect(t.records.allRecords()).toHaveLength(1);
    expect(t.recordWriter.storeRecord.mock.calls[0][0].recordId).toBe(
      t.recordWriter.storeRecord.mock.calls[1][0].recordId,
    );
  });

  it("two overlapping attempts share the token that won and leave one record (BR5.9)", async () => {
    const t = consentSetup();
    const { sessionId } = t.consentedSession();
    const [a, b] = await Promise.all([
      t.writer.storeConsentedRecord(sessionId),
      t.writer.storeConsentedRecord(sessionId),
    ]);
    expect([code(a), code(b)]).toEqual(["OK", "OK"]);
    expect(t.records.allRecords()).toHaveLength(1);
  });

  it("S20: an attempt after deletion started answers STORE_FAILED with no token, record or line", async () => {
    const t = consentSetup();
    const { sessionId } = t.consentedSession();
    const deleted = t.deleter.deleteSessionData(sessionId);
    await jest.advanceTimersByTimeAsync(0);
    expect(await deleted).toEqual({ ok: true, value: { deleted: true } });
    logs.stop();
    logs = captureLogs();
    expect(code(await t.writer.storeConsentedRecord(sessionId))).toBe("STORE_FAILED");
    expect(t.caseReader.consentedExtract).not.toHaveBeenCalled();
    expect(t.records.allRecords()).toEqual([]);
    expect(t.store.rowCount(sessionId)).toBe(0);
    expect(logs.lines()).toEqual([]);
  });

  it("S19: deletion during a slow attempt waits for its store call, then deletes the token", async () => {
    const t = consentSetup();
    const { sessionId } = t.consentedSession();
    t.slowStoreAnswer(3_000);
    const attempt = t.writer.storeConsentedRecord(sessionId);
    await jest.advanceTimersByTimeAsync(1_000);
    let deletionDone = false;
    const deletion = t.deleter.deleteSessionData(sessionId).finally(() => (deletionDone = true));
    await jest.advanceTimersByTimeAsync(1_500);
    expect(deletionDone).toBe(false);
    await jest.advanceTimersByTimeAsync(600);
    expect(await deletion).toEqual({ ok: true, value: { deleted: true } });
    expect(code(await attempt)).toBe("OK");
    expect(t.records.allRecords().length).toBeLessThanOrEqual(1);
    expect(t.store.rowCount(sessionId)).toBe(0);
  });

  it("S19: a token write refused by the closed marker stores nothing", async () => {
    const t = consentSetup({
      delay: (op) =>
        new Promise((r) =>
          setTimeout(r, op === "RecordWriteToken.insertIfAbsentIfOpen" ? 3_000 : 0),
        ),
    });
    const { sessionId } = t.consentedSession();
    const attempt = t.writer.storeConsentedRecord(sessionId);
    await jest.advanceTimersByTimeAsync(500);
    const deletion = t.deleter.deleteSessionData(sessionId);
    await jest.advanceTimersByTimeAsync(3_000);
    expect(code(await attempt)).toBe("STORE_FAILED");
    expect(await deletion).toEqual({ ok: true, value: { deleted: true } });
    expect(t.records.allRecords()).toEqual([]);
    expect(t.store.rowCount(sessionId)).toBe(0);
    expect(failures()).toEqual([
      expect.objectContaining({ step: "consented-record", reasonCode: "write-failed" }),
    ]);
  });

  it("answers at 10 s with three slow calls and starts no call after that", async () => {
    const t = consentSetup({
      delay: (op) =>
        new Promise((r) =>
          setTimeout(r, op === "RecordWriteToken.insertIfAbsentIfOpen" ? 5_500 : 0),
        ),
    });
    const { sessionId } = t.consentedSession();
    t.slowCase(4_900);
    const started = Date.now();
    let answeredAt = 0;
    const attempt = t.writer.storeConsentedRecord(sessionId).finally(() => {
      answeredAt = Date.now();
    });
    await jest.advanceTimersByTimeAsync(ATTEMPT_LIMIT_MS);
    expect(code(await attempt)).toBe("STORE_FAILED");
    expect(answeredAt - started).toBe(ATTEMPT_LIMIT_MS);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(t.recordWriter.storeRecord).not.toHaveBeenCalled();
    expect(t.records.allRecords()).toEqual([]);
    expect(t.guard.inFlightCount(sessionId)).toBe(0);
    expect(failures()).toEqual([
      expect.objectContaining({ step: "consented-record", reasonCode: "write-failed" }),
    ]);
  });

  it("a late extract answer is dropped and leaves no trace", async () => {
    const t = consentSetup();
    const { sessionId } = t.consentedSession();
    t.slowCase(EXTRACT_LIMIT_MS + 1_000);
    const attempt = t.writer.storeConsentedRecord(sessionId);
    await jest.advanceTimersByTimeAsync(EXTRACT_LIMIT_MS);
    expect(code(await attempt)).toBe("STORE_FAILED");
    await jest.advanceTimersByTimeAsync(ATTEMPT_LIMIT_MS);
    const token = await t.sessions.token.find(sessionId, SESSION_ROW_KEY);
    expect(token.ok && token.value).toBeUndefined();
    expect(t.records.allRecords()).toEqual([]);
    expect(failures()).toEqual([
      expect.objectContaining({ step: "consented-record", reasonCode: "extract-failed" }),
    ]);
  });

  it.each([
    [
      "a bill-analysis fault",
      (t: ReturnType<typeof consentSetup>) => t.failCase("STORE_UNAVAILABLE"),
    ],
    ["a findings-report fault", (t: ReturnType<typeof consentSetup>) => t.failExtract("INTERNAL")],
  ])("%s answers STORE_FAILED with extract-failed", async (_name, arrange) => {
    const t = consentSetup();
    const { sessionId } = t.consentedSession();
    arrange(t);
    expect(code(await t.writer.storeConsentedRecord(sessionId))).toBe("STORE_FAILED");
    expect(failures()).toEqual([
      expect.objectContaining({ code: "STORE_FAILED", reasonCode: "extract-failed" }),
    ]);
    expect(t.records.allRecords()).toEqual([]);
  });

  it("a thrown extract read answers STORE_FAILED with extract-failed", async () => {
    const t = consentSetup();
    const { sessionId } = t.consentedSession();
    t.caseReader.consentedExtract.mockRejectedValueOnce(new Error("Ramesh Kumar boom"));
    expect(code(await t.writer.storeConsentedRecord(sessionId))).toBe("STORE_FAILED");
    expect(logs.raw()).not.toContain("Ramesh");
    expect(failures()[0]).toMatchObject({ reasonCode: "extract-failed" });
  });

  it("a record that fails its schema answers STORE_FAILED with schema-failed and no token", async () => {
    const t = consentSetup();
    const { sessionId } = t.consentedSession();
    const extract = s5Input().input.caseExtract;
    t.setExtract(sessionId, { ...extract, lines: [lineView({ category: "Not a category" })] });
    expect(code(await t.writer.storeConsentedRecord(sessionId))).toBe("STORE_FAILED");
    expect(failures()[0]).toMatchObject({ reasonCode: "schema-failed" });
    const token = await t.sessions.token.find(sessionId, SESSION_ROW_KEY);
    expect(token.ok && token.value).toBeUndefined();
  });

  it("a time value the store refuses logs clock-out-of-bounds (R-18)", async () => {
    const t = consentSetup({ offsetSeconds: 3 * 24 * 60 * 60 });
    const { sessionId } = t.consentedSession();
    expect(code(await t.writer.storeConsentedRecord(sessionId))).toBe("STORE_FAILED");
    expect(failures()[0]).toMatchObject({ reasonCode: "clock-out-of-bounds" });
  });

  it("refuses a malformed session ID before entering the guard", async () => {
    const t = consentSetup();
    expect(code(await t.writer.storeConsentedRecord("ses_x" as never))).toBe("VALIDATION_FAILED");
  });

  it("never logs a session ID, record ID, token or stored time", async () => {
    const t = consentSetup({
      recordFault: (op) => (op === "storeRecord" ? "STORE_UNAVAILABLE" : undefined),
    });
    const { sessionId } = t.consentedSession();
    await t.writer.storeConsentedRecord(sessionId);
    const token = await t.sessions.token.find(sessionId, SESSION_ROW_KEY);
    const recordId = token.ok ? token.value?.recordId : undefined;
    expect(recordId).toBeDefined();
    const raw = logs.raw();
    expect(raw).not.toContain(sessionId);
    expect(raw).not.toContain(recordId!);
    expect(raw).not.toContain("2026-03-06T14:00");
    expect(raw).not.toContain("2026-06-04");
  });
});
