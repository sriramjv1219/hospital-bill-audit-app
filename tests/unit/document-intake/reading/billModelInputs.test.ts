// Step 34: the bill model's inputs and results through the service (W11; BR7.6, BR10.3, BR11.1,
// BR11.2; CN-DI1, CN-DI2), and S21: a type correction after reading rebuilds from the bill-model
// step with no page read again. Synthetic files only; fakes stand in for bill-analysis.
import type { FileId, PageId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { CaseProcessingStandIn } from "@/contracts/standins/caseProcessing";
import type { ReadState } from "@/units/document-intake/model/records";
import {
  okRun,
  OTHER_SESSION,
  SESSION,
  setUp,
  syntheticFile,
  type Harness,
} from "../uploads/harness";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error?.code);

async function completed(h: Harness, seed: number, text = "", format: "pdf" | "jpeg" = "pdf") {
  const fileId = await h.upload(syntheticFile(format, 300, seed), {
    fileName: `IMG_00${seed}.${format === "pdf" ? "pdf" : "jpg"}`,
    groupingKey: format === "pdf" ? `p${seed}` : "g1",
  });
  h.state.script = okRun(2, text, format);
  expect(code(await h.complete(fileId))).toBe("OK");
  return fileId;
}

async function markRead(h: Harness, fileId: FileId, state: ReadState = "read") {
  const pages = await h.pagesOf(fileId);
  await h.store.withSessionLock(SESSION, {}, async (tx) => {
    for (const p of pages) await tx.updatePage(p.pageId, { readState: state });
    return ok(undefined);
  });
  return pages.map((p) => p.pageId);
}

const checklist = async (h: Harness) => {
  const read = await h.store.read(SESSION, async (r) => ok(await r.checklist()));
  return read.ok ? read.value : undefined;
};

describe("billModelInputs (W11 step 1, BR11.1)", () => {
  it("answers no stage and no files for a session with no records", async () => {
    const h = setUp();
    const answer = await h.service.billModelInputs(SESSION);
    expect(answer).toEqual({ ok: true, value: { documents: [] } });
  });

  it("answers the bill stage and leaves out files with no page read", async () => {
    const h = setUp();
    await h.stage(SESSION, "still-in-hospital");
    await completed(h, 1, "FINAL BILL");
    const answer = await h.service.billModelInputs(SESSION);
    expect(answer).toEqual({ ok: true, value: { billStage: "still-in-hospital", documents: [] } });
  });

  it("lists read files with their document and current type, in announce order", async () => {
    const h = setUp();
    await h.stage();
    const first = await completed(h, 2, "FINAL BILL");
    const second = await completed(h, 3, "PHARMACY BILL");
    const unread = await completed(h, 4);
    await markRead(h, second);
    await markRead(h, first);
    await markRead(h, unread, "failed");
    const answer = await h.service.billModelInputs(SESSION);
    if (!answer.ok) throw new Error("no inputs");
    const records = [await h.record(first), await h.record(second)];
    expect(answer.value.documents).toEqual([
      {
        fileId: first,
        documentId: records[0]?.documentId,
        documentType: "final-bill",
        removed: false,
      },
      {
        fileId: second,
        documentId: records[1]?.documentId,
        documentType: "pharmacy-bill",
        removed: false,
      },
    ]);
    expect(JSON.stringify(answer.value)).not.toMatch(/IMG_|FINAL|PHARMACY/);
  });

  it("lists a file removed after reading as removed, and the family's later type", async () => {
    const h = setUp();
    await h.stage();
    const kept = await completed(h, 5);
    const gone = await completed(h, 6);
    await markRead(h, kept);
    await markRead(h, gone);
    await h.service.setDocumentType({ sessionId: SESSION, fileId: kept, documentType: "estimate" });
    expect(code(await h.service.removeFile({ sessionId: SESSION, fileId: gone }))).toBe("OK");
    const answer = await h.service.billModelInputs(SESSION);
    if (!answer.ok) throw new Error("no inputs");
    expect(answer.value.documents.map((d) => [d.fileId, d.documentType, d.removed])).toEqual([
      [kept, "estimate", false],
      [gone, "unclassified-bill", true],
    ]);
  });

  it("answers SESSION_INVALID once the session's deletion started", async () => {
    const h = setUp();
    await h.stage();
    await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.markDeletionStarted(h.clock.now());
      return ok(undefined);
    });
    expect(code(await h.service.billModelInputs(SESSION))).toBe("SESSION_INVALID");
  });

  it("refuses a session ID that is not one", async () => {
    const h = setUp();
    expect(code(await h.service.billModelInputs("not-a-session" as never))).toBe(
      "VALIDATION_FAILED",
    );
  });
});

describe("recordBillModelResults (W11 step 2, BR7.6, BR10.3)", () => {
  async function twoFiles(h: Harness) {
    await h.stage();
    const a = await completed(h, 10);
    const b = await completed(h, 11);
    const pa = await markRead(h, a);
    const pb = await markRead(h, b);
    return { a, b, pa, pb };
  }

  it("stores the pairs and files, and a later call replaces them", async () => {
    const h = setUp();
    const { a, b, pa, pb } = await twoFiles(h);
    const first = await h.service.recordBillModelResults({
      sessionId: SESSION,
      duplicatePages: [{ copyPageId: pb[0], keptPageId: pa[0] }],
      summaryBillFileIds: [a],
    });
    expect(code(first)).toBe("OK");
    expect(await checklist(h)).toMatchObject({
      duplicatePages: [{ copyPageId: pb[0], keptPageId: pa[0] }],
      summaryBillFileIds: [a],
      lastBillModelAt: h.clock.now(),
    });
    h.clock.time += 1000;
    await h.service.recordBillModelResults({
      sessionId: SESSION,
      duplicatePages: [],
      summaryBillFileIds: [b],
    });
    expect(await checklist(h)).toMatchObject({
      duplicatePages: [],
      summaryBillFileIds: [b],
      lastBillModelAt: h.clock.now(),
    });
  });

  it("keeps only this session's IDs and drops self-pairs and repeated copies", async () => {
    const h = setUp();
    const { a, pa, pb } = await twoFiles(h);
    const foreignPage = newId("PageId") as PageId;
    const foreignFile = newId("FileId") as FileId;
    await h.service.recordBillModelResults({
      sessionId: SESSION,
      duplicatePages: [
        { copyPageId: pb[0], keptPageId: pa[0] },
        { copyPageId: pb[0], keptPageId: pa[1] },
        { copyPageId: pa[1], keptPageId: pa[1] },
        { copyPageId: foreignPage, keptPageId: pa[0] },
      ],
      summaryBillFileIds: [a, a, foreignFile],
    });
    expect(await checklist(h)).toMatchObject({
      duplicatePages: [{ copyPageId: pb[0], keptPageId: pa[0] }],
      summaryBillFileIds: [a],
    });
  });

  it("never stores another session's pages", async () => {
    const h = setUp();
    const { pa } = await twoFiles(h);
    await h.stage(OTHER_SESSION);
    const answer = await h.service.recordBillModelResults({
      sessionId: OTHER_SESSION,
      duplicatePages: [{ copyPageId: pa[0], keptPageId: pa[1] }],
      summaryBillFileIds: [],
    });
    expect(code(answer)).toBe("OK");
    const other = await h.store.read(OTHER_SESSION, async (r) => ok(await r.checklist()));
    expect(other.ok && other.value?.duplicatePages).toEqual([]);
  });

  it("refuses a malformed input, and a session whose deletion started", async () => {
    const h = setUp();
    await twoFiles(h);
    const bad = await h.service.recordBillModelResults({
      sessionId: SESSION,
      duplicatePages: [{ copyPageId: "pg_x" }],
      summaryBillFileIds: [],
    });
    expect(code(bad)).toBe("VALIDATION_FAILED");
    await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.markDeletionStarted(h.clock.now());
      return ok(undefined);
    });
    const late = await h.service.recordBillModelResults({
      sessionId: SESSION,
      duplicatePages: [],
      summaryBillFileIds: [],
    });
    expect(code(late)).toBe("SESSION_INVALID");
  });
});

describe("S21: a correction after reading rebuilds without reading again (BR11.2)", () => {
  it("passes the family's type to the build, records the results and calls no reader", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await completed(h, 20, "FINAL BILL");
    const pages = await markRead(h, fileId);
    expect(
      code(
        await h.service.setDocumentType({
          sessionId: SESSION,
          fileId,
          documentType: "interim-bill",
        }),
      ),
    ).toBe("OK");

    const built: unknown[] = [];
    let readerCalls = 0;
    const analysis = {
      buildBillModel: async (input: unknown) => {
        built.push(input);
        return ok({
          caseId: newId("CaseId"),
          consistencyIssues: [],
          duplicatePages: [{ copyPageId: pages[1], keptPageId: pages[0] }],
          summaryBillFileIds: [],
        });
      },
      runChecks: async () => ok({ checkRunId: newId("CheckRunId"), outcomes: [] }),
      reportDetails: async () => ok({}),
    };
    const cp = new CaseProcessingStandIn({
      intake: h.service as never,
      analysis: analysis as never,
      findings: {
        buildFindings: async () => ok({ revision: 1 }),
        buildReport: async () => ok({}),
      } as never,
      adapter: {
        name: "recorded-output",
        schemaVersion: 1,
        readPage: async () => {
          readerCalls += 1;
          return fail("INTERNAL", "never called");
        },
      } as never,
    });
    expect((await cp.startJob({ sessionId: SESSION, from: "bill-model" })).ok).toBe(true);
    await cp.jobSettled(SESSION);
    const progress = await cp.progress(SESSION);
    expect(progress.ok && progress.value.jobState).toBe("completed");
    expect(readerCalls).toBe(0);
    expect(built[0]).toMatchObject({
      sessionId: SESSION,
      billStage: "at-discharge",
      documents: [{ fileId, documentType: "interim-bill", removed: false }],
    });
    expect((await checklist(h))?.duplicatePages).toEqual([
      { copyPageId: pages[1], keptPageId: pages[0] },
    ]);
  });
});
