// document-intake code-generation Step 30 (CN-DI1, W11): the case-processing stand-in asks
// document-intake's `billModelInputs` before each build, passes the stage and the documents to
// `buildBillModel`, hands the duplicate pairs and summary-bill files back through
// `recordBillModelResults`, and accepts `startJob` from `bill-model`, which rebuilds without
// reading. Fakes stand in for the other units; every ID and value is synthetic.
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { CaseProcessingStandIn } from "@/contracts/standins/caseProcessing";
import { captureLogs } from "../harness/logCapture";

const SESSION = newId("SessionId");
const FILE = newId("FileId");
const DOC = newId("DocumentId");
const COPY = newId("PageId");
const KEPT = newId("PageId");

interface Seen {
  calls: string[];
  built: unknown[];
  recorded: unknown[];
}

function setUp(
  options: {
    inputs?: () => Result<unknown>;
    record?: () => Result<void>;
    billStageFor?: (s: SessionId) => "at-discharge" | undefined;
  } = {},
) {
  const seen: Seen = { calls: [], built: [], recorded: [] };
  const intake = {
    pagesToProcess: async () => {
      seen.calls.push("pagesToProcess");
      return ok([]);
    },
    billModelInputs: async () => {
      seen.calls.push("billModelInputs");
      return (
        options.inputs?.() ??
        ok({
          billStage: "still-in-hospital",
          documents: [
            { fileId: FILE, documentId: DOC, documentType: "final-bill", removed: false },
          ],
        })
      );
    },
    recordBillModelResults: async (input: unknown) => {
      seen.calls.push("recordBillModelResults");
      seen.recorded.push(input);
      return options.record?.() ?? ok(undefined);
    },
  };
  const analysis = {
    buildBillModel: async (input: unknown) => {
      seen.calls.push("buildBillModel");
      seen.built.push(input);
      return ok({
        caseId: newId("CaseId"),
        consistencyIssues: [],
        duplicatePages: [{ copyPageId: COPY, keptPageId: KEPT }],
        summaryBillFileIds: [FILE],
      });
    },
    runChecks: async () => ok({ checkRunId: newId("CheckRunId"), outcomes: [] }),
    reportDetails: async () => ok({}),
  };
  const findings = {
    buildFindings: async () => ok({ revision: 1 }),
    buildReport: async () => ok({}),
  };
  const cp = new CaseProcessingStandIn({
    intake: intake as never,
    analysis: analysis as never,
    findings: findings as never,
    adapter: {
      name: "recorded-output",
      schemaVersion: 1,
      readPage: async () => fail("X" as never, ""),
    } as never,
    ...(options.billStageFor ? { billStageFor: options.billStageFor } : {}),
  });
  return { cp, seen };
}

async function run(cp: CaseProcessingStandIn, from: "read" | "bill-model") {
  const started = await cp.startJob({ sessionId: SESSION, from });
  expect(started.ok).toBe(true);
  await cp.jobSettled(SESSION);
  const progress = await cp.progress(SESSION);
  if (!progress.ok) throw new Error("no progress");
  return progress.value;
}

describe("the bill-model step with document-intake's inputs (W11, CN-DI1)", () => {
  it("asks the inputs first, builds with them, then records the results", async () => {
    const { cp, seen } = setUp();
    const progress = await run(cp, "read");
    expect(progress.jobState).toBe("completed");
    expect(seen.calls).toEqual([
      "pagesToProcess",
      "billModelInputs",
      "buildBillModel",
      "recordBillModelResults",
    ]);
    expect(seen.built[0]).toMatchObject({
      sessionId: SESSION,
      billStage: "still-in-hospital",
      documents: [{ fileId: FILE, documentId: DOC, documentType: "final-bill", removed: false }],
    });
    expect(seen.recorded[0]).toEqual({
      sessionId: SESSION,
      duplicatePages: [{ copyPageId: COPY, keptPageId: KEPT }],
      summaryBillFileIds: [FILE],
    });
  });

  it("falls back to the injected bill stage when document-intake has none", async () => {
    const { cp, seen } = setUp({
      inputs: () => ok({ documents: [] }),
      billStageFor: () => "at-discharge",
    });
    await run(cp, "read");
    expect(seen.built[0]).toMatchObject({ billStage: "at-discharge", documents: [] });
  });

  it("rebuilds from bill-model without reading a page (BR11.2)", async () => {
    const { cp, seen } = setUp();
    const progress = await run(cp, "bill-model");
    expect(progress.jobState).toBe("completed");
    expect(progress.steps.every((s) => s.state === "done")).toBe(true);
    expect(seen.calls).not.toContain("pagesToProcess");
    expect(seen.calls[0]).toBe("billModelInputs");
  });

  it("fails the bill-model step, building nothing, when the inputs cannot be read", async () => {
    const logs = captureLogs();
    const { cp, seen } = setUp({ inputs: () => fail("STORE_UNAVAILABLE", "synthetic outage") });
    const progress = await run(cp, "read");
    logs.stop();
    expect(progress.jobState).toBe("failed");
    expect(progress.steps.find((s) => s.step === "bill-model")?.state).toBe("failed");
    expect(seen.calls).not.toContain("buildBillModel");
    expect(logs.lines().some((l) => l.event === "unit.failure" && l.step === "bill-model")).toBe(
      true,
    );
  });

  it("fails the step when the results cannot be recorded, so no stale prompt is shown", async () => {
    const logs = captureLogs();
    const { cp } = setUp({ record: () => fail("SESSION_INVALID", "synthetic end") });
    const progress = await run(cp, "read");
    logs.stop();
    expect(progress.steps.find((s) => s.step === "bill-model")?.state).toBe("failed");
    expect(progress.steps.find((s) => s.step === "checks")?.state).toBe("pending");
  });

  it("still leaves startJob from checks to the real unit", async () => {
    const { cp } = setUp();
    const answer = await cp.startJob({ sessionId: SESSION, from: "checks" });
    expect(!answer.ok && answer.error.code).toBe("NOT_IMPLEMENTED");
  });
});
