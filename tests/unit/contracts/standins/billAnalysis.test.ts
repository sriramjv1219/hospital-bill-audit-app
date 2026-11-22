// Step 10: bill-analysis stand-in and the recorded-output adapter (C10, C3; BR2.4, BR8.1, BR9.1 to BR9.3).
import type { Result } from "@/contracts/types/errors";
import type { PageId, SessionId } from "@/contracts/types/ids";
import type { BillReaderAdapter } from "@/contracts/types/interfaces/c6";
import type { PageReading } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { BILL_READER_POLICY } from "@/contracts/server/retry/policies";
import { BillAnalysisStandIn, parseAmountPaise } from "@/contracts/standins/billAnalysis";
import { RecordedOutputAdapter } from "@/contracts/standins/recordedOutputAdapter";
import {
  FAILING_FIXTURE_SHA256,
  READABLE_FIXTURE_SHA256,
  RECORDINGS,
} from "@/contracts/standins/recordings";
import { STUB_RULE_SNAPSHOT } from "@/contracts/standins/stubSnapshot";
import { captureLogs, type CapturedLogs } from "../harness/logCapture";
import { readFixture, sha256 } from "../harness/standIns";

const FAST_READER = { ...BILL_READER_POLICY, backoffMs: [1, 1, 1], jitterMs: 0 };
const sessionId = "ses_BBBBBBBBBBBBBBBBBBBBBB" as SessionId;
const pageId = "pag_BBBBBBBBBBBBBBBBBBBBBB" as PageId;

function code(result: Result<unknown>) {
  return result.ok ? "OK" : result.error.code;
}

describe("recorded-output adapter (C3)", () => {
  const adapter = new RecordedOutputAdapter();

  it("has recordings keyed by the SHA-256 of the two synthetic fixtures", async () => {
    expect(sha256(await readFixture("skeleton-bill.pdf"))).toBe(READABLE_FIXTURE_SHA256);
    expect(sha256(await readFixture("skeleton-bill-fail.pdf"))).toBe(FAILING_FIXTURE_SHA256);
    expect(Object.isFrozen(RECORDINGS)).toBe(true);
  });

  it("answers the readable fixture with its synthetic reading, values as printed (BR9.3)", async () => {
    const read = await adapter.readPage({
      pageImage: await readFixture("skeleton-bill.pdf"),
      pageNumber: 3,
      documentType: "itemised-bill",
    });
    expect(read.ok).toBe(true);
    const reading = (read.ok ? read.value : undefined) as PageReading;
    expect(reading.pageNumber).toBe(3);
    expect(reading.lineItems).toHaveLength(4);
    const nets = reading.lineItems.map((l) => l.cells.find((c) => c.field === "net")?.text);
    expect(nets).toEqual(["7,500.00", "20.00", "-450.00", "1,200.00"]);
  });

  it("answers the fixture marked to fail with READ_REJECTED", async () => {
    const read = await adapter.readPage({
      pageImage: await readFixture("skeleton-bill-fail.pdf"),
      pageNumber: 1,
      documentType: "itemised-bill",
    });
    expect(code(read)).toBe("READ_REJECTED");
  });

  it("answers any other page with READ_REJECTED and the reason no recording", async () => {
    const read = await adapter.readPage({
      pageImage: new Uint8Array([1, 2, 3]),
      pageNumber: 1,
      documentType: "itemised-bill",
    });
    expect(read).toEqual(fail("READ_REJECTED", "no recording"));
  });

  it("is named recorded-output with schema version 1", () => {
    expect(adapter.name).toBe("recorded-output");
    expect(adapter.schemaVersion).toBe(1);
  });
});

describe("parseAmountPaise (BR2.1, BR2.4, BR9.3)", () => {
  it.each([
    ["7,500.00", 750_000],
    ["-450.00", -45_000],
    ["20", 2_000],
    ["1,50,000.50", 15_000_050],
    ["0.5", 50],
  ])("parses %p as %p paise", (text, paise) => {
    expect(parseAmountPaise(text)).toBe(paise);
  });

  it.each(["abc", "1.234", "", "₹ 100", "12,34,56,78,90,12.00"])("refuses %p", (text) => {
    expect(parseAmountPaise(text)).toBeUndefined();
  });
});

describe("bill-analysis stand-in", () => {
  let logs: CapturedLogs;
  let analysis: BillAnalysisStandIn;
  const adapter = new RecordedOutputAdapter();

  beforeEach(() => {
    logs = captureLogs();
    analysis = new BillAnalysisStandIn({ readerPolicy: FAST_READER });
  });
  afterEach(() => logs.stop());

  async function readFixturePage(
    name: "skeleton-bill.pdf" | "skeleton-bill-fail.pdf",
    using: BillReaderAdapter = adapter,
  ) {
    return analysis.readPage({
      sessionId,
      pageId,
      pageImage: await readFixture(name),
      documentType: "itemised-bill",
      adapter: using,
    });
  }

  it("reads a page into an ExtractionResult", async () => {
    expect(await readFixturePage("skeleton-bill.pdf")).toEqual(
      ok({ extractionId: expect.stringMatching(/^ext_/), pageId, state: "read", lineCount: 4 }),
    );
  });

  it("turns a refused page into READ_FAILED", async () => {
    expect(await readFixturePage("skeleton-bill-fail.pdf")).toEqual(
      fail("READ_FAILED", "page could not be read"),
    );
  });

  it("retries a failing reader per the policy, then READ_FAILED (BR9.2)", async () => {
    let calls = 0;
    const flaky: BillReaderAdapter = {
      name: "recorded-output",
      schemaVersion: 1,
      readPage: async () => ((calls += 1), fail("SERVICE_UNAVAILABLE", "synthetic outage")),
    };
    expect(code(await readFixturePage("skeleton-bill.pdf", flaky))).toBe("READ_FAILED");
    expect(calls).toBe(4);
  });

  it("treats a malformed reading from an adapter as READ_FAILED", async () => {
    const malformed: BillReaderAdapter = {
      name: "recorded-output",
      schemaVersion: 1,
      readPage: async () => ok({ readerName: "x" } as PageReading),
    };
    expect(code(await readFixturePage("skeleton-bill.pdf", malformed))).toBe("READ_FAILED");
  });

  it("builds a stub case from the lines as read, with the reversal kept negative (BR2.4)", async () => {
    await readFixturePage("skeleton-bill.pdf");
    const model = await analysis.buildBillModel({ sessionId, snapshot: STUB_RULE_SNAPSHOT });
    expect(model).toEqual(ok({ caseId: expect.stringMatching(/^cas_/), consistencyIssues: [] }));
    expect(analysis.caseLines(sessionId).map((l) => l.netAmountPaise)).toEqual([
      750_000, 2_000, -45_000, 120_000,
    ]);
  });

  it("records the snapshot's versions on the case and the check run (BR8.1)", async () => {
    await readFixturePage("skeleton-bill.pdf");
    await analysis.buildBillModel({ sessionId, snapshot: STUB_RULE_SNAPSHOT });
    await analysis.runChecks({ sessionId, snapshot: STUB_RULE_SNAPSHOT });
    expect(analysis.recordedVersions(sessionId)).toEqual({
      case: "stand-in-0",
      checkRun: "stand-in-0",
    });
  });

  it("runs every check in the snapshot as could not run: stand-in", async () => {
    await analysis.buildBillModel({ sessionId, snapshot: STUB_RULE_SNAPSHOT });
    const run = await analysis.runChecks({ sessionId, snapshot: STUB_RULE_SNAPSHOT });
    expect(run).toEqual(
      ok({
        checkRunId: expect.stringMatching(/^crn_/),
        outcomes: STUB_RULE_SNAPSHOT.checks.map((c) => ({
          checkId: c.checkId,
          outcome: "could-not-run",
          note: "stand-in",
        })),
      }),
    );
  });

  it("refuses runChecks, viewCase and viewLines before a case exists", async () => {
    expect(code(await analysis.runChecks({ sessionId, snapshot: STUB_RULE_SNAPSHOT }))).toBe(
      "NOT_FOUND",
    );
    expect(code(await analysis.viewCase(sessionId))).toBe("NOT_FOUND");
    expect(code(await analysis.viewLines(sessionId))).toBe("NOT_FOUND");
  });

  it("shows the case details and the lines as read", async () => {
    await readFixturePage("skeleton-bill.pdf");
    await analysis.buildBillModel({
      sessionId,
      snapshot: STUB_RULE_SNAPSHOT,
      billStage: "at-discharge",
    });
    const view = await analysis.viewCase(sessionId);
    expect(view.ok && view.value.hospitalName?.value).toBe("Sample Care Hospital (synthetic)");
    expect(view.ok && view.value.billStage).toBe("at-discharge");
    const lines = await analysis.viewLines(sessionId);
    expect(lines.ok && lines.value.lines.map((l) => l.netAmount.value)).toEqual([
      "7,500.00",
      "20.00",
      "-450.00",
      "1,200.00",
    ]);
    expect(lines.ok && lines.value.toConfirm).toEqual([]);
  });

  it("builds an empty case when no page could be read", async () => {
    await readFixturePage("skeleton-bill-fail.pdf");
    expect(code(await analysis.buildBillModel({ sessionId, snapshot: STUB_RULE_SNAPSHOT }))).toBe(
      "OK",
    );
    expect(analysis.caseLines(sessionId)).toEqual([]);
  });

  it("deletes everything of the session and refuses later writes (BR5.5, BR5.9)", async () => {
    await readFixturePage("skeleton-bill.pdf");
    await analysis.buildBillModel({ sessionId, snapshot: STUB_RULE_SNAPSHOT });
    expect(await analysis.deleteSessionData(sessionId)).toEqual(ok({ deleted: true }));
    expect(await analysis.deleteSessionData(sessionId)).toEqual(ok({ deleted: true }));
    expect(code(await analysis.viewCase(sessionId))).toBe("NOT_FOUND");
    expect(code(await readFixturePage("skeleton-bill.pdf"))).toBe("SESSION_INVALID");
    expect(analysis.listSessionKeyedEntities()).toEqual(["ExtractionResult", "Case", "CheckRun"]);
  });

  it("never logs page content (BR9.1)", async () => {
    await readFixturePage("skeleton-bill.pdf");
    await readFixturePage("skeleton-bill-fail.pdf");
    for (const probe of ["Sample Care Hospital", "Room charges", "-450.00", "8,270.00"]) {
      expect(logs.raw()).not.toContain(probe);
    }
  });
});
