// The bill-model step with document-intake's inputs (document-intake code-generation Step 30;
// CN-DI1, W11), moved from the contracts stand-in onto the real case-processing unit at
// case-processing code-generation Step 54. The unit asks document-intake's `billModelInputs` before
// each build, passes the stage and the documents to `buildBillModel`, hands the duplicate pairs and
// summary-bill files back through `recordBillModelResults`, and accepts `startJob` from
// `bill-model`, which rebuilds without reading, and from `checks`. Fakes stand in for the other
// units; every ID and value is synthetic.
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import type { CaseProcessingUnit } from "@/units/case-processing";
import { captureLogs } from "../../contracts/harness/logCapture";
import { realUnit, runToEnd } from "./realUnit";

const SESSION = newId("SessionId") as SessionId;
const PAGE = newId("PageId");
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
      return ok([
        {
          fileId: FILE,
          pageId: PAGE,
          pageNumber: 1,
          documentId: DOC,
          documentType: "final-bill",
          source: "pdf" as const,
        },
      ]);
    },
    pageImage: async () => {
      seen.calls.push("pageImage");
      return ok(Uint8Array.of(1));
    },
    recordReadResults: async () => {
      seen.calls.push("recordReadResults");
      return ok(undefined);
    },
    releaseOriginal: async () => {
      seen.calls.push("releaseOriginal");
      return ok({ deleted: true as const });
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
    readPage: async () => {
      seen.calls.push("readPage");
      return ok({
        extractionId: newId("ExtractionId"),
        pageId: PAGE,
        state: "read",
        lineCount: 1,
        legibility: 0.9,
      });
    },
  };
  const cp = realUnit({
    intake: intake as never,
    analysis: analysis as never,
    ...(options.billStageFor ? { billStageFor: options.billStageFor } : {}),
  });
  return { cp, seen };
}

function run(cp: CaseProcessingUnit, from: "read" | "bill-model" | "checks") {
  return runToEnd(cp, SESSION, from);
}

describe("the bill-model step with document-intake's inputs (W11, CN-DI1)", () => {
  it("asks the inputs first, builds with them, then records the results", async () => {
    const { cp, seen } = setUp();
    const progress = await run(cp, "read");
    expect(progress.jobState).toBe("completed");
    const billModelCalls = seen.calls.filter((c) =>
      ["billModelInputs", "buildBillModel", "recordBillModelResults"].includes(c),
    );
    expect(billModelCalls).toEqual(["billModelInputs", "buildBillModel", "recordBillModelResults"]);
    expect(seen.calls.indexOf("billModelInputs")).toBeGreaterThan(
      seen.calls.lastIndexOf("releaseOriginal"),
    );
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
    expect(logs.lines().some((l) => l.event === "job.step-failed" && l.step === "bill-model")).toBe(
      true,
    );
    expect(JSON.stringify(logs.lines())).not.toContain("synthetic outage");
  });

  it("fails the step when the results cannot be recorded, so no stale prompt is shown", async () => {
    const { cp } = setUp({ record: () => fail("STORE_UNAVAILABLE", "synthetic outage") });
    const progress = await run(cp, "read");
    expect(progress.jobState).toBe("failed");
    expect(progress.steps.find((s) => s.step === "bill-model")?.state).toBe("failed");
    expect(progress.steps.find((s) => s.step === "checks")?.state).toBe("pending");
  });

  it("stops without writing when document-intake answers SESSION_INVALID, and the deletion leaves nothing", async () => {
    const logs = captureLogs();
    const { cp, seen } = setUp({ record: () => fail("SESSION_INVALID", "synthetic end") });
    expect((await cp.startJob({ sessionId: SESSION, from: "read" })).ok).toBe(true);
    for (let i = 0; i < 50 && !logs.lines().some((l) => l.event === "job.cancelled"); i += 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    logs.stop();
    expect(logs.lines().find((l) => l.event === "job.cancelled")).toMatchObject({
      reasonCode: "SESSION_INVALID",
    });
    expect(seen.calls).not.toContain("runChecks");
    expect((await cp.deleteSessionData(SESSION)).ok).toBe(true);
    const left = await cp.store.readSession(SESSION);
    expect(left.ok && left.value.jobs).toEqual([]);
    await cp.shutdown();
  });

  it("accepts startJob from checks, which neither reads nor rebuilds the bill model", async () => {
    const { cp, seen } = setUp();
    const progress = await run(cp, "checks");
    expect(progress.jobState).toBe("completed");
    expect(seen.calls).not.toContain("readPage");
    expect(seen.calls).not.toContain("buildBillModel");
  });
});
