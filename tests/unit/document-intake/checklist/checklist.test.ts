// Business-logic tests for the checklist (code-generation Steps 54 and 59; W13 steps 2 to 4;
// BR10.1 to BR10.4, BR7.6): the fixed table per stage, present from the session's files (released
// ones included, removed and refused ones not), the two pairs, the itemised bill after a
// summary-only bill, and the bill model's duplicate-page and summary-bill prompts. Pure, with
// made-up records, plus the checklist read through the in-memory profile.
import type { DocumentId, FileId, PageId, SessionId } from "@/contracts/types/ids";
import type { DocumentType } from "@/contracts/types/shapes";
import { Checklist } from "@/contracts/server/schemas/shapes";
import { billModelPrompts, pagePromptsOf } from "@/units/document-intake/checklist/prompts";
import {
  CHECKLIST_TABLE,
  checklistItems,
  countsForChecklist,
  needsItemisedBill,
  presentItems,
} from "@/units/document-intake/model/checklist";
import {
  newFileRecord,
  type IntakeDocument,
  type IntakeFile,
  type IntakePage,
} from "@/units/document-intake/model/records";
import { okRun, setUp, SESSION, syntheticFile } from "../uploads/harness";

const S = `ses_${"K".repeat(22)}` as SessionId;
const fid = (n: number) => `fil_${String(n).padStart(22, "0")}` as FileId;
const did = (n: number) => `doc_${String(n).padStart(22, "0")}` as DocumentId;
const pid = (f: number, n: number) => `pag_${String(f * 100 + n).padStart(22, "0")}` as PageId;

function file(n: number, documentType: DocumentType, over: Partial<IntakeFile> = {}): IntakeFile {
  return {
    ...newFileRecord({
      fileId: fid(n),
      sessionId: S,
      groupingKey: `g${n}`,
      announceSeq: n,
      sizeBytes: 1000,
      sha256: "c".repeat(64),
      chunkSize: 4_194_304,
      now: 0,
    }),
    documentId: did(n),
    uploadState: "complete",
    pageCount: 1,
    documentType,
    typeSource: "printed-title",
    ...over,
  };
}

const doc = (n: number): IntakeDocument => ({
  documentId: did(n),
  sessionId: S,
  groupingKey: `g${n}`,
  kind: "pdf",
  orderChanged: false,
});

const page = (f: number, n: number, over: Partial<IntakePage> = {}): IntakePage => ({
  pageId: pid(f, n),
  fileId: fid(f),
  pageNumber: n,
  readState: "read",
  contentFound: true,
  reuploadRequested: false,
  reuploadSkipped: false,
  ...over,
});

describe("the checklist table (BR10.1)", () => {
  it("asks for the interim bill while still in hospital", () => {
    expect(checklistItems("still-in-hospital", [], [])).toEqual({
      present: [],
      missing: ["interim-bill"],
      optional: ["pharmacy-bill", "payment-receipt", "estimate-or-package-letter"],
    });
  });

  it("asks for the final bill and the discharge summary at discharge", () => {
    const items = checklistItems("at-discharge", [], []);
    expect(items.missing).toEqual(["final-bill", "discharge-summary"]);
    expect(items.optional).toEqual(
      expect.arrayContaining(["interim-bill", "implant-invoice-or-sticker"]),
    );
  });

  it("adds the payment receipt as missing once already paid", () => {
    expect(checklistItems("already-paid", [], []).missing).toEqual([
      "final-bill",
      "discharge-summary",
      "payment-receipt",
    ]);
  });

  it("answers empty lists while the stage question is pending (W13 step 1)", () => {
    expect(checklistItems(undefined, [file(1, "final-bill")], [])).toEqual({
      present: [],
      missing: [],
      optional: [],
    });
  });

  it("names every table item with a known item code", () => {
    for (const row of Object.values(CHECKLIST_TABLE)) {
      const parsed = Checklist.safeParse({
        present: [],
        missing: row.missing,
        optional: row.optional,
        pagePrompts: [],
      });
      expect(parsed.success).toBe(true);
    }
  });
});

describe("present items (BR10.2)", () => {
  it("moves the discharge summary from missing to present once uploaded", () => {
    const before = checklistItems("at-discharge", [file(1, "final-bill")], []);
    expect(before.missing).toEqual(["discharge-summary"]);
    const after = checklistItems(
      "at-discharge",
      [file(1, "final-bill"), file(2, "discharge-summary")],
      [],
    );
    expect(after.missing).toEqual([]);
    expect(after.present).toEqual(["final-bill", "discharge-summary"]);
  });

  it("counts released files, and not removed or refused ones", () => {
    expect(countsForChecklist({ uploadState: "released" })).toBe(true);
    expect(countsForChecklist({ uploadState: "removed" })).toBe(false);
    expect(countsForChecklist({ uploadState: "refused" })).toBe(false);
    const items = checklistItems(
      "at-discharge",
      [
        file(1, "final-bill", { uploadState: "released" }),
        file(2, "discharge-summary", { uploadState: "removed" }),
        file(3, "pharmacy-bill", { uploadState: "refused", refusalCode: "FILE_DAMAGED" }),
      ],
      [],
    );
    expect(items.present).toEqual(["final-bill"]);
    expect(items.missing).toEqual(["discharge-summary"]);
    expect(items.optional).toContain("pharmacy-bill");
  });

  it("makes a pair present from either of its types", () => {
    expect([...presentItems(["estimate"])]).toEqual(["estimate", "estimate-or-package-letter"]);
    expect([...presentItems(["implant-sticker"])]).toContain("implant-invoice-or-sticker");
    const items = checklistItems("at-discharge", [file(1, "package-letter")], []);
    expect(items.optional).not.toContain("estimate-or-package-letter");
    expect(items.present).toContain("estimate-or-package-letter");
  });

  it("never turns an optional item into a missing one from the bill's contents (BR10.4)", () => {
    const items = checklistItems("at-discharge", [file(1, "final-bill")], []);
    expect(items.missing).not.toContain("pharmacy-bill");
    expect(items.optional).toContain("pharmacy-bill");
  });
});

describe("the itemised bill after a summary-only bill (BR10.3)", () => {
  it("adds itemised-bill as missing when the only bill is summary-only", () => {
    const files = [file(1, "final-bill"), file(2, "discharge-summary")];
    expect(needsItemisedBill(files, [fid(1)])).toBe(true);
    expect(checklistItems("at-discharge", files, [fid(1)]).missing).toEqual(["itemised-bill"]);
  });

  it("drops it once a bill that is not summary-only is present", () => {
    const files = [file(1, "final-bill"), file(2, "interim-bill")];
    expect(needsItemisedBill(files, [fid(1)])).toBe(false);
    expect(checklistItems("at-discharge", files, [fid(1)]).missing).not.toContain("itemised-bill");
  });

  it("does not count a removed bill as the itemised one", () => {
    const files = [file(1, "final-bill"), file(2, "final-bill", { uploadState: "removed" })];
    expect(needsItemisedBill(files, [fid(1)])).toBe(true);
  });

  it("asks for nothing more when the bill model marked no bill summary-only", () => {
    expect(needsItemisedBill([file(1, "final-bill")], [])).toBe(false);
  });
});

describe("the bill model's prompts (BR7.6)", () => {
  it("raises one duplicate-page prompt per copy page, naming its page and place", () => {
    const files = [file(1, "final-bill", { pageCount: 2 })];
    const pages = [page(1, 1), page(1, 2)];
    const prompts = pagePromptsOf([doc(1)], files, pages, {
      duplicatePages: [{ copyPageId: pid(1, 2), keptPageId: pid(1, 1) }],
      summaryBillFileIds: [],
    });
    expect(prompts).toEqual([
      {
        documentId: did(1),
        fileId: fid(1),
        pageId: pid(1, 2),
        pageNumber: 2,
        prompt: "duplicate-page",
      },
    ]);
  });

  it("raises one summary-bill prompt per summary-only file, and none for a removed one", () => {
    const prompts = billModelPrompts(
      doc(1),
      [],
      [file(1, "final-bill"), file(2, "final-bill", { uploadState: "removed" })],
      { duplicatePages: [], summaryBillFileIds: [fid(1), fid(2)] },
    );
    expect(prompts).toEqual([{ documentId: did(1), fileId: fid(1), prompt: "summary-bill" }]);
  });

  it("raises nothing for the kept page of a pair", () => {
    const prompts = pagePromptsOf(
      [doc(1)],
      [file(1, "final-bill", { pageCount: 2 })],
      [page(1, 1), page(1, 2)],
      {
        duplicatePages: [{ copyPageId: pid(1, 2), keptPageId: pid(1, 1) }],
        summaryBillFileIds: [],
      },
    );
    expect(prompts.map((p) => p.pageId)).toEqual([pid(1, 2)]);
  });
});

describe("the checklist through the unit (W13)", () => {
  it("adds the itemised bill as missing after the bill model marks the bill summary-only", async () => {
    const h = setUp();
    await h.stage();
    h.state.script = okRun(2, "FINAL BILL");
    const fileId = await h.upload(syntheticFile("pdf", 3_000), { fileName: "final bill.pdf" });
    expect((await h.complete(fileId)).ok).toBe(true);
    const before = await h.service.checklist(SESSION);
    if (!before.ok) throw new Error("checklist failed");
    expect(before.value.missing).not.toContain("itemised-bill");
    const recorded = await h.service.recordBillModelResults({
      sessionId: SESSION,
      duplicatePages: [],
      summaryBillFileIds: [fileId],
    });
    expect(recorded.ok).toBe(true);
    const after = await h.service.checklist(SESSION);
    if (!after.ok) throw new Error("checklist failed");
    expect(after.value.missing).toContain("itemised-bill");
    expect(after.value.pagePrompts.map((p) => p.prompt)).toContain("summary-bill");
    expect(Checklist.safeParse(after.value).success).toBe(true);
  });

  it("keeps a released file present after its original is deleted (BR10.2)", async () => {
    const h = setUp();
    await h.stage();
    h.state.script = okRun(1, "DISCHARGE SUMMARY");
    const fileId = await h.upload(syntheticFile("pdf", 2_000), {
      fileName: "discharge summary.pdf",
    });
    expect((await h.complete(fileId)).ok).toBe(true);
    const type = await h.service.setDocumentType({
      sessionId: SESSION,
      fileId,
      documentType: "discharge-summary",
    });
    expect(type.ok).toBe(true);
    expect((await h.service.releaseOriginal({ sessionId: SESSION, fileId })).ok).toBe(true);
    const list = await h.service.checklist(SESSION);
    if (!list.ok) throw new Error("checklist failed");
    expect(list.value.present).toContain("discharge-summary");
    expect(list.value.missing).toEqual(["final-bill"]);
  });
});
