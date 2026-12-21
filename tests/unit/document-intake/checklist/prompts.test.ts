// Business-logic tests for the checklist's page prompts, first form (code-generation Steps 46 and
// 47; W13 steps 3 and 4; BR7.5): documents in announce order, only files that hold pages, a
// replacement standing in, and no duplicate-page or summary-bill prompt without the bill model's lists
// (those come in Group 4, tested in checklist.test.ts). Pure, with
// made-up records.
import type { DocumentId, FileId, PageId, SessionId } from "@/contracts/types/ids";
import { pagePromptsOf } from "@/units/document-intake/checklist/prompts";
import {
  newFileRecord,
  type IntakeDocument,
  type IntakeFile,
  type IntakePage,
} from "@/units/document-intake/model/records";

const SESSION = `ses_${"C".repeat(22)}` as SessionId;
const docId = (n: number) => `doc_${String(n).padStart(22, "0")}` as DocumentId;
const fileId = (n: number) => `fil_${String(n).padStart(22, "0")}` as FileId;
const pageId = (f: number, n: number) => `pag_${String(f * 100 + n).padStart(22, "0")}` as PageId;

function doc(n: number, over: Partial<IntakeDocument> = {}): IntakeDocument {
  return {
    documentId: docId(n),
    sessionId: SESSION,
    groupingKey: `g${n}`,
    kind: "pdf",
    orderChanged: false,
    ...over,
  };
}

function file(seq: number, d: number, over: Partial<IntakeFile> = {}): IntakeFile {
  return {
    ...newFileRecord({
      fileId: fileId(seq),
      sessionId: SESSION,
      groupingKey: `g${d}`,
      announceSeq: seq,
      sizeBytes: 1000,
      sha256: "b".repeat(64),
      chunkSize: 4_194_304,
      now: 0,
    }),
    documentId: docId(d),
    uploadState: "complete",
    pageCount: 1,
    documentType: "final-bill",
    typeSource: "printed-title",
    ...over,
  };
}

function page(f: number, n: number, over: Partial<IntakePage> = {}): IntakePage {
  return {
    pageId: pageId(f, n),
    fileId: fileId(f),
    pageNumber: n,
    readState: "read",
    contentFound: true,
    reuploadRequested: false,
    reuploadSkipped: false,
    ...over,
  };
}

const kinds = (p: ReturnType<typeof pagePromptsOf>) => p.map((x) => x.prompt);

describe("pagePromptsOf (BR7.5)", () => {
  it("answers no prompt for a session with nothing uploaded", () => {
    expect(pagePromptsOf([], [], [])).toEqual([]);
  });

  it("answers no prompt for a read, typed, complete document", () => {
    expect(pagePromptsOf([doc(1)], [file(1, 1)], [page(1, 1)])).toEqual([]);
  });

  it("names the document, file, page and place of an unreadable page", () => {
    const prompts = pagePromptsOf(
      [doc(1)],
      [file(1, 1, { pageCount: 2 })],
      [page(1, 1), page(1, 2, { readState: "unreadable", reuploadRequested: true })],
    );
    expect(prompts).toEqual([
      {
        documentId: docId(1),
        fileId: fileId(1),
        pageId: pageId(1, 2),
        pageNumber: 2,
        prompt: "unreadable",
      },
    ]);
  });

  it("asks again for a failed read with read-failed", () => {
    const prompts = pagePromptsOf(
      [doc(1)],
      [file(1, 1)],
      [page(1, 1, { readState: "failed", contentFound: undefined, reuploadRequested: true })],
    );
    expect(kinds(prompts)).toEqual(["read-failed"]);
  });

  it("puts documents in the order their first file was announced", () => {
    const prompts = pagePromptsOf(
      [doc(2), doc(1)],
      [file(1, 1), file(2, 2)],
      [
        page(1, 1, { readState: "unreadable", reuploadRequested: true }),
        page(2, 1, { readState: "unreadable", reuploadRequested: true }),
      ],
    );
    expect(prompts.map((p) => p.documentId)).toEqual([docId(1), docId(2)]);
  });

  it("leaves out removed, refused and still-uploading files", () => {
    const prompts = pagePromptsOf(
      [doc(1), doc(2), doc(3)],
      [
        file(1, 1, { uploadState: "removed" }),
        file(2, 2, { uploadState: "refused", refusalCode: "FILE_DAMAGED" }),
        file(3, 3, { uploadState: "receiving" }),
      ],
      [page(1, 1, { readState: "unreadable", reuploadRequested: true })],
    );
    expect(prompts).toEqual([]);
  });

  it("keeps the prompts of a released file", () => {
    const prompts = pagePromptsOf(
      [doc(1)],
      [file(1, 1, { uploadState: "released", notAHospitalDocument: true })],
      [page(1, 1, { contentFound: false })],
    );
    expect(kinds(prompts)).toEqual(["not-a-hospital-document"]);
  });

  it("drops the prompt once an applied replacement stands in the page's place", () => {
    const prompts = pagePromptsOf(
      [doc(1)],
      [file(1, 1), file(2, 1, { replacesPageId: pageId(1, 1), replacementApplied: true })],
      [page(1, 1, { readState: "unreadable", replacedByFileId: fileId(2) }), page(2, 1)],
    );
    expect(prompts).toEqual([]);
  });

  it("keeps the prompt while the replacement is still being received", () => {
    const prompts = pagePromptsOf(
      [doc(1)],
      [file(1, 1), file(2, 1, { replacesPageId: pageId(1, 1), uploadState: "receiving" })],
      [page(1, 1, { readState: "unreadable", reuploadRequested: true })],
    );
    expect(kinds(prompts)).toEqual(["unreadable"]);
  });

  it("asks one confirm-type per document, never one per photo", () => {
    const untyped = { documentType: "unclassified-bill" as const, typeSource: "none" as const };
    const prompts = pagePromptsOf(
      [doc(1, { kind: "photos" })],
      [file(1, 1, untyped), file(2, 1, untyped), file(3, 1, untyped)],
      [page(1, 1), page(2, 1), page(3, 1)],
    );
    expect(kinds(prompts)).toEqual(["confirm-type"]);
  });

  it("waits with confirm-type and out-of-order until every page has a result", () => {
    const prompts = pagePromptsOf(
      [doc(1, { orderChanged: true })],
      [file(1, 1, { documentType: "unclassified-bill", typeSource: "none", pageCount: 2 })],
      [page(1, 1), page(1, 2, { readState: "waiting" })],
    );
    expect(prompts).toEqual([]);
  });

  it("names the order used when the pages were reordered", () => {
    const prompts = pagePromptsOf(
      [doc(1, { orderChanged: true, pageOrder: [pageId(1, 2), pageId(1, 1)] })],
      [file(1, 1, { pageCount: 2 })],
      [
        page(1, 1, { printedPage: 2, printedTotal: 2 }),
        page(1, 2, { printedPage: 1, printedTotal: 2 }),
      ],
    );
    expect(prompts).toEqual([{ documentId: docId(1), prompt: "out-of-order", orderUsed: [1, 2] }]);
  });

  it("names the missing numbers of a 7-page bill sent without page 3", () => {
    const printed = [1, 2, 4, 5, 6, 7];
    const prompts = pagePromptsOf(
      [doc(1)],
      [file(1, 1, { pageCount: 6 })],
      printed.map((n, i) => page(1, i + 1, { printedPage: n, printedTotal: 7 })),
    );
    expect(prompts).toEqual([
      { documentId: docId(1), prompt: "missing-page", missingPageNumbers: [3] },
    ]);
  });

  it("flags only the photo that showed no hospital content, and not once kept", () => {
    const docs = [doc(1, { kind: "photos" })];
    const pages = [page(1, 1), page(2, 1, { contentFound: false })];
    const flagged = pagePromptsOf(
      docs,
      [file(1, 1), file(2, 1, { notAHospitalDocument: true })],
      pages,
    );
    expect(flagged).toEqual([
      { documentId: docId(1), fileId: fileId(2), prompt: "not-a-hospital-document" },
    ]);
    const kept = pagePromptsOf(
      docs,
      [file(1, 1), file(2, 1, { notAHospitalDocument: true, keptByFamily: true })],
      pages,
    );
    expect(kept).toEqual([]);
  });

  it("raises no duplicate-page or summary-bill prompt from the pages alone, only from the bill model (BR7.6)", () => {
    const prompts = pagePromptsOf(
      [doc(1)],
      [file(1, 1, { pageCount: 2, documentType: "summary-bill" })],
      [page(1, 1, { printedPage: 1 }), page(1, 2, { printedPage: 1 })],
    );
    expect(kinds(prompts)).not.toContain("duplicate-page");
    expect(kinds(prompts)).not.toContain("summary-bill");
  });

  it("carries no text from the bill in any prompt", () => {
    const prompts = pagePromptsOf(
      [doc(1)],
      [file(1, 1, { notAHospitalDocument: true })],
      [page(1, 1, { contentFound: false, titleType: "final-bill" })],
    );
    for (const p of prompts) {
      expect(Object.keys(p).sort()).toEqual(expect.arrayContaining(["documentId", "prompt"]));
      expect(JSON.stringify(p)).not.toMatch(/bill/i);
    }
  });
});
