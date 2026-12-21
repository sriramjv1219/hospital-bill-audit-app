// The Bolt 29 demo through the contracts container (code-generation Step 50): a synthetic 7-page
// bill sent without page 3 goes through document-intake (the container's C8 since Step 50, with the
// real child-process renderer) and the case-processing stand-in's read step, which reads each cut
// page with the recorded-output adapter and records its result; the checklist then names page 3 as
// missing. Every page is made up by the fixture script; nothing comes from a real bill.
import { MISSING_PAGE_BILL_PRINTED } from "@/units/bill-analysis/reading/recordings";
import { textPdf } from "@/scripts/document-intake/make-fixtures";
import {
  openSession,
  processAll,
  testContainer,
  upload,
  type TestContainer,
} from "../../contracts/harness/standIns";

jest.setTimeout(120_000);

let env: TestContainer;
beforeEach(async () => {
  env = await testContainer();
});
afterEach(() => env.cleanup());

describe("the Bolt 29 demo: a 7-page bill missing page 3", () => {
  it("names page 3 as missing once every page was read, and releases the original", async () => {
    const sessionId = await openSession(env.c);
    const bill = textPdf(MISSING_PAGE_BILL_PRINTED.length, {
      order: MISSING_PAGE_BILL_PRINTED,
      total: 7,
    });
    const fileId = await upload(env.c, sessionId, bill);
    const before = await env.c.documentIntake.checklist(sessionId);
    expect(before.ok && before.value.pagePrompts).toEqual([]);
    await processAll(env.c, sessionId);
    const progress = await env.c.caseProcessing.progress(sessionId);
    expect(progress.ok && progress.value.failedPages).toBe(0);
    const checklist = await env.c.documentIntake.checklist(sessionId);
    expect(checklist.ok && checklist.value.pagePrompts).toEqual([
      expect.objectContaining({ prompt: "missing-page", missingPageNumbers: [3] }),
    ]);
    const listing = await env.c.documentIntake.listFiles(sessionId);
    expect(listing.ok && listing.value.files).toEqual([
      expect.objectContaining({ fileId, uploadState: "released", documentType: "final-bill" }),
    ]);
  });
});
