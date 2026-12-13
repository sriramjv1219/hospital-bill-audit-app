// Step 8: the allow-list logger and alerts (NFR8.1, NFR8.4; BR1.4, BR3.4, BR9.1).
import {
  clearLogValueValidators,
  filterFields,
  log,
  logFault,
  registerLogValueValidator,
  type LogFields,
} from "@/contracts/server/log/logger";
import { raiseAlert } from "@/contracts/server/log/alerts";
import type { LogEvent } from "@/contracts/server/log/events";
import { newCorrelationId, newId } from "@/contracts/server/ids/newId";
import { captureLogs, type CapturedLogs } from "../harness/logCapture";

const SYNTHETIC_LINE = "Synthetic room charges ward B";
const SYNTHETIC_PASSWORD = "synthetic-pdf-password-1234";

describe("allow-list logger", () => {
  let logs: CapturedLogs;
  beforeEach(() => (logs = captureLogs()));
  afterEach(() => logs.stop());

  it("writes one JSON line with the event, level and allowed fields", () => {
    const jobId = newId("JobId");
    const correlationId = newCorrelationId();
    log("job.step-done", { step: "read", durationMs: 12.4, count: 2, jobId, correlationId });
    const [line] = logs.lines();
    expect(line).toEqual(
      expect.objectContaining({
        level: "info",
        event: "job.step-done",
        step: "read",
        durationMs: 12,
        count: 2,
        jobId,
        correlationId,
      }),
    );
    expect(typeof line.time).toBe("string");
  });

  it("drops fields that are not on the allow-list", () => {
    log("unit.failure", {
      code: "NOT_FOUND",
      description: SYNTHETIC_LINE,
      password: SYNTHETIC_PASSWORD,
      amount: 45_000,
    } as LogFields);
    expect(logs.raw()).not.toContain(SYNTHETIC_LINE);
    expect(logs.raw()).not.toContain(SYNTHETIC_PASSWORD);
    expect(logs.raw()).not.toContain("45000");
    expect(logs.lines()[0]).toEqual(expect.objectContaining({ code: "NOT_FOUND" }));
  });

  it("drops a value of the wrong form in an allowed field", () => {
    const filtered = filterFields({
      code: "MADE_UP_CODE",
      step: SYNTHETIC_LINE,
      count: -1,
      durationMs: "fast",
      ruleLibraryVersion: "free text with spaces",
      correlationId: "abc",
      jobId: newId("FileId"),
    });
    expect(filtered).toEqual({});
  });

  it("drops a session ID wherever it is put", () => {
    const sessionId = newId("SessionId");
    log("unit.failure", {
      ruleLibraryVersion: sessionId,
      correlationId: sessionId,
      jobId: sessionId,
      sessionId,
    } as unknown as LogFields);
    expect(logs.raw()).not.toContain(sessionId);
  });

  it("never writes free text: an unknown event is replaced by a fixed one", () => {
    log(SYNTHETIC_LINE as LogEvent, { code: "INTERNAL" });
    const [line] = logs.lines();
    expect(line.event).toBe("log.rejected-event");
    expect(logs.raw()).not.toContain(SYNTHETIC_LINE);
  });

  it("writes an INTERNAL stack trace with the message replaced by the event name", () => {
    logFault("unit.fault", new Error(`failed on ${SYNTHETIC_LINE} with ${SYNTHETIC_PASSWORD}`));
    const [line] = logs.lines();
    expect(line.code).toBe("INTERNAL");
    expect(String(line.stack).split("\n")[0]).toBe("Error: unit.fault");
    expect(String(line.stack)).toMatch(/\n\s+at /);
    expect(logs.raw()).not.toContain(SYNTHETIC_LINE);
    expect(logs.raw()).not.toContain(SYNTHETIC_PASSWORD);
  });

  it("logs a fault that is not an Error without any of its content", () => {
    logFault("unit.fault", { message: SYNTHETIC_LINE });
    expect(logs.lines()[0].stack).toBe("Error: unit.fault");
    expect(logs.raw()).not.toContain(SYNTHETIC_LINE);
  });

  it("writes alerts through the same logger, marked as alerts", () => {
    raiseAlert("alert.owner-delete-failed", {
      step: "delete-bill-analysis",
      code: "STORE_UNAVAILABLE",
    });
    expect(logs.alerts()).toEqual([
      expect.objectContaining({
        level: "error",
        event: "alert.owner-delete-failed",
        step: "delete-bill-analysis",
        code: "STORE_UNAVAILABLE",
        alert: true,
      }),
    ]);
  });

  it("refuses an alert event outside the closed list", () => {
    raiseAlert("alert.free-text" as never);
    expect(logs.alerts()).toEqual([]);
    expect(logs.lines()[0].event).toBe("log.rejected-event");
  });
});

describe("value checks per unit (CN-29) and the feedback-insights events (CN-38)", () => {
  let logs: CapturedLogs;
  beforeEach(() => {
    clearLogValueValidators();
    logs = captureLogs();
  });
  afterEach(() => {
    logs.stop();
    clearLogValueValidators();
  });

  it("keeps both bill-analysis's and feedback-insights's reason codes", () => {
    registerLogValueValidator("bill-analysis", "reasonCode", (v) => v === "no-reference");
    registerLogValueValidator("feedback-insights", "reasonCode", (v) => v === "write-failed");
    expect(filterFields({ reasonCode: "no-reference" })).toEqual({ reasonCode: "no-reference" });
    expect(filterFields({ reasonCode: "write-failed" })).toEqual({ reasonCode: "write-failed" });
  });

  it("drops a reason code no unit registered", () => {
    registerLogValueValidator("bill-analysis", "reasonCode", (v) => v === "no-reference");
    expect(filterFields({ reasonCode: "made-up-code" })).toEqual({});
  });

  it("replaces only one unit's check when it registers again", () => {
    registerLogValueValidator("bill-analysis", "reasonCode", (v) => v === "old-code");
    registerLogValueValidator("feedback-insights", "reasonCode", (v) => v === "write-failed");
    registerLogValueValidator("bill-analysis", "reasonCode", (v) => v === "new-code");
    expect(filterFields({ reasonCode: "old-code" })).toEqual({});
    expect(filterFields({ reasonCode: "new-code" })).toEqual({ reasonCode: "new-code" });
    expect(filterFields({ reasonCode: "write-failed" })).toEqual({ reasonCode: "write-failed" });
  });

  it("lets another unit's check accept a value when one check throws", () => {
    registerLogValueValidator("bill-analysis", "reasonCode", () => {
      throw new Error("broken check");
    });
    registerLogValueValidator("feedback-insights", "reasonCode", (v) => v === "write-failed");
    expect(filterFields({ reasonCode: "write-failed" })).toEqual({ reasonCode: "write-failed" });
  });

  it("writes feedback.call with its validated operation, code and duration", () => {
    registerLogValueValidator("feedback-insights", "feedbackOperation", (v) => v === "rateFinding");
    log("feedback.call", { feedbackOperation: "rateFinding", code: "RATE_LIMITED", durationMs: 3 });
    expect(logs.lines()[0]).toEqual(
      expect.objectContaining({
        level: "info",
        event: "feedback.call",
        feedbackOperation: "rateFinding",
        code: "RATE_LIMITED",
        durationMs: 3,
      }),
    );
    log("feedback.call", { feedbackOperation: "deleteEverything" });
    expect(logs.lines()[1].feedbackOperation).toBeUndefined();
  });

  it("writes record-store.gauges with its count fields and a signed clock offset", () => {
    const gauges = {
      pastDue5m: 0,
      pastDue1h: 1,
      recordCount: 150_000,
      groupRowCount: 3_600_000,
      storeBytes: 2_600_000_000,
      cleanupAgeHours: 2,
      clockOffsetSeconds: -30,
    };
    log("record-store.gauges", gauges);
    expect(logs.lines()[0]).toEqual(
      expect.objectContaining({ event: "record-store.gauges", ...gauges }),
    );
  });

  it("drops a count field that is negative or fractional, and an offset out of bounds", () => {
    expect(
      filterFields({ recordCount: -1, storeBytes: 1.5, clockOffsetSeconds: 40_000_001 }),
    ).toEqual({});
    expect(filterFields({ clockOffsetSeconds: 1.5 })).toEqual({});
  });

  it("drops an ID-like value in the operation label even if a check would accept it", () => {
    const sessionId = newId("SessionId");
    registerLogValueValidator("feedback-insights", "feedbackOperation", () => true);
    expect(filterFields({ feedbackOperation: `${sessionId} x` })).toEqual({});
    log("feedback.call", { feedbackOperation: "rateFinding", sessionId } as LogFields);
    expect(logs.raw()).not.toContain(sessionId);
  });
});
