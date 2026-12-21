// The document-intake log lines and their closed lists (observability-design sections 1 and 3;
// code-generation Step 19; NFR18.1, NFR18.4). A value off a list is dropped by the logger.
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { BUSY_QUEUE_FULL, BUSY_WAIT } from "@/units/document-intake/render/permits";
import { LOCK_BUSY_REASON } from "@/units/document-intake/store/store";
import {
  busyReasonOf,
  CUT_WAIT_REASON,
  logCall,
  logCompletion,
  logDeletion,
  logPermitsHeld,
  logRender,
  logRevert,
  outcomeOf,
  registerDocumentIntakeLabels,
} from "@/units/document-intake/telemetry/events";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";

let logs: CapturedLogs;
beforeEach(() => {
  registerDocumentIntakeLabels();
  logs = captureLogs();
});
afterEach(() => logs.stop());

describe("busy reasons and outcomes", () => {
  it.each([
    [BUSY_QUEUE_FULL, "renderer-queue-full"],
    [BUSY_WAIT, "renderer-wait"],
    [LOCK_BUSY_REASON, "lock-wait"],
    [CUT_WAIT_REASON, "cut-wait"],
  ])("maps %j to %s", (reason, label) => {
    expect(busyReasonOf(fail("STORE_UNAVAILABLE", reason))).toBe(label);
    expect(outcomeOf(fail("STORE_UNAVAILABLE", reason))).toBe("busy");
  });

  it("labels other answers ok, refused, unavailable or internal", () => {
    expect(outcomeOf(ok(undefined))).toBe("ok");
    expect(outcomeOf(fail("LIMIT_FILES", "x", 20))).toBe("refused");
    expect(outcomeOf(fail("STORE_UNAVAILABLE", "store down"))).toBe("unavailable");
    expect(outcomeOf(fail("INTERNAL", "x"))).toBe("internal");
    expect(busyReasonOf(fail("LIMIT_FILES", CUT_WAIT_REASON))).toBeUndefined();
  });
});

describe("the lines", () => {
  it("writes a call line, with the code of a refusal and a busy line for a busy answer", () => {
    logCall("announceFile", fail("LIMIT_FILES", "x", 20), 12, false);
    logCall("completeFile", fail("STORE_UNAVAILABLE", CUT_WAIT_REASON), 5_000, true);
    const lines = logs.lines();
    expect(lines[0]).toMatchObject({
      event: "document-intake.call",
      intakeOperation: "announceFile",
      intakeOutcome: "refused",
      intakeWaited: "no",
      durationMs: 12,
      code: "LIMIT_FILES",
    });
    expect(lines[1]).toMatchObject({ intakeOutcome: "busy", intakeWaited: "yes" });
    expect(lines[2]).toMatchObject({
      event: "document-intake.busy",
      intakeOperation: "completeFile",
      busyReason: "cut-wait",
    });
  });

  it("writes completion, render, revert, deletion and permits lines", () => {
    logCompletion(ok(undefined), 900, true);
    logRender({
      mode: "intake-cut",
      outcome: "unreachable",
      durationMs: 40,
      permitWaitMs: 3,
      runs: 1,
      requestId: `req_${"R".repeat(22)}`,
    });
    logRevert("renderer-unreachable", false);
    logDeletion("removal", true, 307);
    logPermitsHeld(2);
    const [completion, render, revert, deletion, permits] = logs.lines();
    expect(completion).toMatchObject({ intakeOutcome: "ok", intakeBurst: "yes", durationMs: 900 });
    expect(render).toMatchObject({
      rendererMode: "intake-cut",
      rendererOutcome: "unreachable",
      permitWaitMs: 3,
      count: 1,
      correlationId: `req_${"R".repeat(22)}`,
    });
    expect(revert).toMatchObject({ revertReason: "renderer-unreachable", count: 0 });
    expect(deletion).toMatchObject({
      deletionKind: "removal",
      intakeOutcome: "confirmed",
      count: 307,
    });
    expect(permits).toMatchObject({ event: "document-intake.permits", permitsHeld: 2 });
  });

  it("drops a label value off its closed list", () => {
    log("document-intake.call", { intakeOperation: "uploadEverything", intakeOutcome: "ok" });
    const [line] = logs.lines();
    expect(line.intakeOperation).toBeUndefined();
    expect(line.intakeOutcome).toBe("ok");
  });
});
