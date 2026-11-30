// Step 8: the allow-list logger and alerts (NFR8.1, NFR8.4; BR1.4, BR3.4, BR9.1).
import { filterFields, log, logFault, type LogFields } from "@/contracts/server/log/logger";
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
