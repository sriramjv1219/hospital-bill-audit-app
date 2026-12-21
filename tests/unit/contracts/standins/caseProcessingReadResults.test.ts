// document-intake code-generation Step 40 (CN-DI2, W9): the case-processing stand-in records each
// page's result with document-intake's `recordReadResults` once the read step has answered, read,
// unreadable or failed, passing the legibility, the printed "Page n of m", whether content was
// found and the printed title, and nothing for a failed page. Fakes stand in for the other units;
// every ID and value is synthetic.
import type { Result } from "@/contracts/types/errors";
import type { ExtractionResult } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { RecordReadResultsInput } from "@/contracts/server/schemas/operations";
import { parseInput } from "@/contracts/server/schemas/parse";
import { CaseProcessingStandIn } from "@/contracts/standins/caseProcessing";
import { captureLogs } from "../harness/logCapture";

const SESSION = newId("SessionId");
const FILE = newId("FileId");
const DOC = newId("DocumentId");
const PAGES = [newId("PageId"), newId("PageId"), newId("PageId")];

type ReadAnswer = Result<ExtractionResult>;

function setUp(
  options: {
    read?: (pageNumber: number) => ReadAnswer;
    image?: (pageNumber: number) => Result<Uint8Array>;
    record?: () => Result<void>;
  } = {},
) {
  const calls: string[] = [];
  const recorded: unknown[] = [];
  const intake = {
    pagesToProcess: async () =>
      ok(
        PAGES.map((pageId, i) => ({
          fileId: FILE,
          pageId,
          pageNumber: i + 1,
          documentId: DOC,
          documentType: "final-bill",
        })),
      ),
    pageImage: async (input: { pageId: string }) => {
      calls.push(`pageImage:${PAGES.indexOf(input.pageId as never) + 1}`);
      const n = PAGES.indexOf(input.pageId as never) + 1;
      return options.image?.(n) ?? ok(Uint8Array.of(n));
    },
    recordReadResults: async (input: unknown) => {
      calls.push("recordReadResults");
      recorded.push(input);
      return options.record?.() ?? ok(undefined);
    },
    releaseOriginal: async () => {
      calls.push("releaseOriginal");
      return ok({ deleted: true as const });
    },
    billModelInputs: async () => ok({ documents: [] }),
    recordBillModelResults: async () => ok(undefined),
  };
  const analysis = {
    readPage: async (input: { pageNumber: number; pageId: string }): Promise<ReadAnswer> =>
      options.read?.(input.pageNumber) ??
      ok({
        extractionId: newId("ExtractionId"),
        pageId: input.pageId as never,
        state: "read",
        lineCount: 3,
        legibility: 0.9,
        pageOfPage: { current: input.pageNumber, total: 3 },
        contentFound: true,
        ...(input.pageNumber === 1 ? { printedTitle: "FINAL BILL (synthetic)" } : {}),
      }),
    buildBillModel: async () =>
      ok({
        caseId: newId("CaseId"),
        consistencyIssues: [],
        duplicatePages: [],
        summaryBillFileIds: [],
      }),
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
    adapter: { name: "recorded-output", schemaVersion: 1, readPage: async () => ok({}) } as never,
  });
  return { cp, calls, recorded };
}

async function run(cp: CaseProcessingStandIn) {
  const started = await cp.startJob({ sessionId: SESSION, from: "read" });
  expect(started.ok).toBe(true);
  await cp.jobSettled(SESSION);
  const progress = await cp.progress(SESSION);
  if (!progress.ok) throw new Error("no progress");
  return progress.value;
}

describe("the read step records each page's result (W9, CN-DI2)", () => {
  it("records one result per page, after its read and before the release", async () => {
    const { cp, calls, recorded } = setUp();
    const progress = await run(cp);
    expect(progress.jobState).toBe("completed");
    expect(recorded).toHaveLength(3);
    expect(calls.indexOf("recordReadResults")).toBeGreaterThan(calls.indexOf("pageImage:1"));
    expect(calls.lastIndexOf("recordReadResults")).toBeLessThan(calls.indexOf("releaseOriginal"));
  });

  it("passes the legibility, the printed numbers, the content flag and page 1's title", async () => {
    const { cp, recorded } = setUp();
    await run(cp);
    const first = recorded.find((r) => (r as { pageId: string }).pageId === PAGES[0]) as Record<
      string,
      unknown
    >;
    expect(first).toEqual({
      sessionId: SESSION,
      pageId: PAGES[0],
      readState: "read",
      legibility: 0.9,
      pageOfPage: { current: 1, total: 3 },
      contentFound: true,
      printedTitle: "FINAL BILL (synthetic)",
    });
    const second = recorded.find((r) => (r as { pageId: string }).pageId === PAGES[1]);
    expect(second).not.toHaveProperty("printedTitle");
  });

  it("records an unreadable page as unreadable, with its legibility", async () => {
    const { cp, recorded } = setUp({
      read: (n) =>
        ok({
          extractionId: newId("ExtractionId"),
          pageId: PAGES[n - 1],
          state: "unreadable",
          lineCount: 0,
          legibility: 0.1,
        }),
    });
    await run(cp);
    expect(recorded[0]).toMatchObject({ readState: "unreadable", legibility: 0.1 });
  });

  it("records a page the reader gave up on as failed, with nothing else", async () => {
    const { cp, recorded } = setUp({
      read: (n) => (n === 2 ? fail("READ_REJECTED", "synthetic failure") : (undefined as never)),
    });
    const progress = await run(cp);
    expect(progress.failedPages).toBe(1);
    const failed = recorded.find((r) => (r as { pageId: string }).pageId === PAGES[1]);
    expect(failed).toEqual({ sessionId: SESSION, pageId: PAGES[1], readState: "failed" });
  });

  it("records a failed extraction state without its reading fields", async () => {
    const { cp, recorded } = setUp({
      read: (n) =>
        ok({
          extractionId: newId("ExtractionId"),
          pageId: PAGES[n - 1],
          state: "failed",
          lineCount: 0,
          legibility: 0.4,
        }),
    });
    await run(cp);
    expect(recorded[0]).toEqual({ sessionId: SESSION, pageId: PAGES[0], readState: "failed" });
  });

  it("sends results that pass the strict recordReadResults schema", async () => {
    const { cp, recorded } = setUp({
      read: (n) =>
        n === 3
          ? fail("READ_REJECTED", "synthetic")
          : ok({
              extractionId: newId("ExtractionId"),
              pageId: PAGES[n - 1],
              state: n === 2 ? "unreadable" : "read",
              lineCount: 1,
              legibility: 0.5,
            }),
    });
    await run(cp);
    for (const input of recorded) expect(parseInput(RecordReadResultsInput, input).ok).toBe(true);
  });

  it("records nothing for a page whose image is no longer held", async () => {
    const { cp, recorded } = setUp({
      image: (n) => (n === 1 ? fail("NOT_FOUND", "gone") : ok(Uint8Array.of(n))),
    });
    await run(cp);
    expect(recorded).toHaveLength(2);
    expect(recorded.map((r) => (r as { pageId: string }).pageId)).not.toContain(PAGES[0]);
  });

  it("logs a refused record by its code only and goes on with the job", async () => {
    const logs = captureLogs();
    const { cp, calls } = setUp({ record: () => fail("STORE_UNAVAILABLE", "synthetic outage") });
    const progress = await run(cp);
    expect(progress.jobState).toBe("completed");
    expect(calls).toContain("releaseOriginal");
    const lines = logs.lines().filter((l) => l.event === "unit.failure" && l.step === "read");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({ code: "STORE_UNAVAILABLE" });
    expect(JSON.stringify(logs.lines())).not.toContain("synthetic outage");
    expect(JSON.stringify(logs.lines())).not.toContain("FINAL BILL");
    logs.stop();
  });
});
