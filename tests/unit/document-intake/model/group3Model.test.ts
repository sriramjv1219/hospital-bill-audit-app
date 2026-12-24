// Data model tests for document-intake Group 3 (code-generation Step 41): page order from printed
// numbers, the document's places with replacements standing in, the missing-page rule that waits
// for re-uploads, the unreadable and read-failed prompts with their wording inputs, and password
// attempts left. Synthetic values only.
import fc from "fast-check";
import type { DocumentId, FileId, PageId, SessionId } from "@/contracts/types/ids";
import {
  everyPageHasResult,
  hasDocumentPages,
  slotsInGivenOrder,
  slotsInOrderUsed,
} from "@/units/document-intake/model/documentPages";
import { pageOrder, type OrderedPage } from "@/units/document-intake/model/order";
import {
  afterWrongPassword,
  attemptsLeft,
  PASSWORD_ATTEMPTS,
} from "@/units/document-intake/model/passwords";
import {
  awaitsReupload,
  documentPrompts,
  missingPageNumbers,
  reuploadPrompts,
  wordingOf,
} from "@/units/document-intake/model/prompts";
import {
  newFileRecord,
  type IntakeFile,
  type IntakePage,
} from "@/units/document-intake/model/records";

const SESSION = `ses_${"A".repeat(22)}` as SessionId;
const DOC = `doc_${"D".repeat(22)}` as DocumentId;
const fileId = (n: number) => `fil_${String(n).padStart(22, "0")}` as FileId;
const pageId = (f: number, n: number) => `pag_${String(f * 100 + n).padStart(22, "0")}` as PageId;

function file(seq: number, over: Partial<IntakeFile> = {}): IntakeFile {
  return {
    ...newFileRecord({
      fileId: fileId(seq),
      sessionId: SESSION,
      groupingKey: "g1",
      announceSeq: seq,
      sizeBytes: 1000,
      sha256: "a".repeat(64),
      chunkSize: 4_194_304,
      now: 0,
    }),
    documentId: DOC,
    uploadState: "complete",
    pageCount: 1,
    ...over,
  };
}

function page(f: number, n: number, over: Partial<IntakePage> = {}): IntakePage {
  return {
    pageId: pageId(f, n),
    fileId: fileId(f),
    pageNumber: n,
    readState: "read",
    reuploadRequested: false,
    reuploadSkipped: false,
    ...over,
  };
}

/** A 7-page PDF document with the printed numbers given. */
function sevenPagePdf(
  printed: (number | undefined)[],
  over: (n: number) => Partial<IntakePage> = () => ({}),
) {
  const files = [file(1, { format: "pdf", pageCount: printed.length })];
  const pages = printed.map((p, i) =>
    page(1, i + 1, {
      ...(p !== undefined ? { printedPage: p, printedTotal: 7 } : {}),
      ...over(i + 1),
    }),
  );
  return { files, pages, document: { documentId: DOC, orderChanged: false } };
}

const ordered = (ids: number[]): OrderedPage[] =>
  ids.map((n, i) => ({ pageId: pageId(1, i + 1), readState: "read", printedPage: n }));

describe("page order from printed numbers (BR4.3, BR4.4)", () => {
  it("sorts four shuffled photos by their printed numbers and says the order changed (S15)", () => {
    const pages = ordered([3, 1, 4, 2]);
    const result = pageOrder(pages);
    expect(result.order).toEqual([pages[1], pages[3], pages[0], pages[2]].map((p) => p.pageId));
    expect(result.changed).toBe(true);
    expect(result.orderUsed).toEqual([1, 2, 3, 4]);
  });

  it("keeps an already ordered document as it is, with no change", () => {
    const result = pageOrder(ordered([1, 2, 3]));
    expect(result.changed).toBe(false);
    expect(result.orderUsed).toEqual([1, 2, 3]);
  });

  it("puts a repeated number straight after its first, the page given first staying first", () => {
    const pages = ordered([2, 1, 2, 3]);
    const result = pageOrder(pages);
    expect(result.order).toEqual([pages[1], pages[0], pages[2], pages[3]].map((p) => p.pageId));
    expect(result.orderUsed).toEqual([1, 2, 2, 3]);
  });

  it("keeps the order given when any read page has no printed number", () => {
    const pages: OrderedPage[] = [...ordered([2, 1]), { pageId: pageId(1, 9), readState: "read" }];
    const result = pageOrder(pages);
    expect(result.order).toEqual(pages.map((p) => p.pageId));
    expect(result.changed).toBe(false);
  });

  it("keeps unreadable and failed pages in their given place", () => {
    const pages: OrderedPage[] = [
      { pageId: pageId(1, 1), readState: "read", printedPage: 3 },
      { pageId: pageId(1, 2), readState: "unreadable" },
      { pageId: pageId(1, 3), readState: "read", printedPage: 1 },
      { pageId: pageId(1, 4), readState: "failed" },
    ];
    const result = pageOrder(pages);
    expect(result.order).toEqual([pageId(1, 3), pageId(1, 2), pageId(1, 1), pageId(1, 4)]);
  });

  it("keeps the order given when no page was read", () => {
    const pages: OrderedPage[] = [
      { pageId: pageId(1, 1), readState: "unreadable" },
      { pageId: pageId(1, 2), readState: "failed" },
    ];
    expect(pageOrder(pages).changed).toBe(false);
  });

  it("always answers a permutation of the pages given, sorted when all are numbered", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 60 }), { minLength: 1, maxLength: 60 }),
        (nums) => {
          const pages = ordered(nums);
          const result = pageOrder(pages);
          expect([...result.order].sort()).toEqual(pages.map((p) => p.pageId).sort());
          expect(result.orderUsed).toEqual([...nums].sort((a, b) => a - b));
        },
      ),
    );
  });
});

describe("a document's places (BR4.5, BR7.4)", () => {
  it("lists photos by announce order and a PDF's pages by number", () => {
    const files = [file(3), file(1), file(2)];
    const pages = [page(3, 1), page(1, 1), page(2, 1)];
    const slots = slotsInGivenOrder({ documentId: DOC }, files, pages);
    expect(slots.map((s) => s.file.fileId)).toEqual([fileId(1), fileId(2), fileId(3)]);
    expect(slots.map((s) => s.givenPosition)).toEqual([1, 2, 3]);
  });

  it("leaves out removed, refused and uncut files, and other documents", () => {
    const files = [
      file(1),
      file(2, { uploadState: "removed" }),
      file(3, { uploadState: "refused", refusalCode: "FILE_DAMAGED" }),
      file(4, { uploadState: "receiving" }),
      file(5, { documentId: `doc_${"E".repeat(22)}` as DocumentId }),
      file(6, { uploadState: "released" }),
    ];
    const pages = files.map((f) => page(Number(f.fileId.slice(-2)), 1));
    const slots = slotsInGivenOrder({ documentId: DOC }, files, pages);
    expect(slots.map((s) => s.file.fileId)).toEqual([fileId(1), fileId(6)]);
    expect(hasDocumentPages({ uploadState: "released" })).toBe(true);
    expect(hasDocumentPages({ uploadState: "locked" })).toBe(false);
  });

  it("stands a complete replacement in the replaced page's place, and follows a second one", () => {
    const pdf = file(1, { format: "pdf", pageCount: 3 });
    const first = file(2, { replacesPageId: pageId(1, 2), replacementApplied: true });
    const second = file(3, { replacesPageId: pageId(2, 1), replacementApplied: true });
    const pages = [
      page(1, 1),
      page(1, 2, { readState: "unreadable", replacedByFileId: fileId(2) }),
      page(1, 3),
      page(2, 1, { readState: "failed", replacedByFileId: fileId(3) }),
      page(3, 1),
    ];
    const slots = slotsInGivenOrder({ documentId: DOC }, [pdf, first, second], pages);
    expect(slots).toHaveLength(3);
    expect(slots[1].page.pageId).toBe(pageId(3, 1));
    expect(slots[1].file.fileId).toBe(fileId(3));
    expect(slots[1].chain).toEqual([pageId(1, 2), pageId(2, 1), pageId(3, 1)]);
  });

  it("does not stand in a replacement that is not complete or was removed", () => {
    const pdf = file(1, { format: "pdf", pageCount: 2 });
    const pending = file(2, {
      replacesPageId: pageId(1, 2),
      uploadState: "splitting",
      replacementApplied: false,
    });
    const pages = [
      page(1, 1),
      page(1, 2, { readState: "unreadable", replacedByFileId: fileId(2) }),
    ];
    const slots = slotsInGivenOrder({ documentId: DOC }, [pdf, pending], pages);
    expect(slots[1].page.pageId).toBe(pageId(1, 2));
  });

  it("orders places by pageOrder, matching a place by any page that stood in it", () => {
    const files = [
      file(1),
      file(2),
      file(3, { replacesPageId: pageId(1, 1), replacementApplied: true }),
    ];
    const pages = [page(1, 1, { replacedByFileId: fileId(3) }), page(2, 1), page(3, 1)];
    const slots = slotsInOrderUsed(
      { documentId: DOC, pageOrder: [pageId(2, 1), pageId(1, 1)] },
      files,
      pages,
    );
    expect(slots.map((s) => s.page.pageId)).toEqual([pageId(2, 1), pageId(3, 1)]);
  });

  it("is complete only when no place still waits for its result", () => {
    const { files, pages } = sevenPagePdf([1, 2, 3]);
    expect(everyPageHasResult(slotsInGivenOrder({ documentId: DOC }, files, pages))).toBe(true);
    pages[1] = { ...pages[1], readState: "waiting" };
    expect(everyPageHasResult(slotsInGivenOrder({ documentId: DOC }, files, pages))).toBe(false);
    expect(everyPageHasResult([])).toBe(false);
  });
});

describe("the missing-page rule (BR7.2)", () => {
  it("names page 3 of a 7-page bill marked 1, 2 and 4 to 7 (S13)", () => {
    const { files, pages } = sevenPagePdf([1, 2, 4, 5, 6, 7]);
    expect(missingPageNumbers(slotsInGivenOrder({ documentId: DOC }, files, pages))).toEqual([3]);
  });

  it("waits while page 3 is blurred and asked for again (S14)", () => {
    const { files, pages } = sevenPagePdf([1, 2, undefined, 4, 5, 6, 7], (n) =>
      n === 3 ? { readState: "unreadable", reuploadRequested: true } : {},
    );
    const slots = slotsInGivenOrder({ documentId: DOC }, files, pages);
    expect(missingPageNumbers(slots)).toEqual([]);
    expect(reuploadPrompts(slots)).toEqual([
      expect.objectContaining({ prompt: "unreadable", pageNumber: 3, pageId: pageId(1, 3) }),
    ]);
  });

  it("names the number once the blurred page is skipped", () => {
    const { files, pages } = sevenPagePdf([1, 2, undefined, 4, 5, 6, 7], (n) =>
      n === 3 ? { readState: "unreadable", reuploadSkipped: true } : {},
    );
    expect(missingPageNumbers(slotsInGivenOrder({ documentId: DOC }, files, pages))).toEqual([3]);
  });

  it("names nothing while a page still waits for its result, or with no printed total", () => {
    const waiting = sevenPagePdf([1, 2, 4], (n) => (n === 2 ? { readState: "waiting" } : {}));
    expect(
      missingPageNumbers(slotsInGivenOrder({ documentId: DOC }, waiting.files, waiting.pages)),
    ).toEqual([]);
    const files = [file(1, { format: "pdf", pageCount: 2 })];
    const pages = [page(1, 1, { printedPage: 1 }), page(1, 2, { printedPage: 3 })];
    expect(missingPageNumbers(slotsInGivenOrder({ documentId: DOC }, files, pages))).toEqual([]);
  });

  it("names every number of a document missing more than one, using the largest total", () => {
    const files = [file(1, { format: "pdf", pageCount: 2 })];
    const pages = [
      page(1, 1, { printedPage: 1, printedTotal: 4 }),
      page(1, 2, { printedPage: 4, printedTotal: 5 }),
    ];
    expect(missingPageNumbers(slotsInGivenOrder({ documentId: DOC }, files, pages))).toEqual([
      2, 3, 5,
    ]);
  });
});

describe("re-upload prompts and their wording (BR7.2, BR7.3, BR7.7)", () => {
  it("raises unreadable and read-failed, naming the place in the order used", () => {
    const { files, pages } = sevenPagePdf([1, 2, 3, 4], (n) =>
      n === 4
        ? { readState: "failed", reuploadRequested: true }
        : n === 2
          ? { readState: "unreadable", reuploadRequested: true }
          : {},
    );
    const slots = slotsInGivenOrder({ documentId: DOC }, files, pages);
    expect(reuploadPrompts(slots)).toEqual([
      {
        documentId: DOC,
        fileId: fileId(1),
        pageId: pageId(1, 2),
        pageNumber: 2,
        prompt: "unreadable",
      },
      {
        documentId: DOC,
        fileId: fileId(1),
        pageId: pageId(1, 4),
        pageNumber: 4,
        prompt: "read-failed",
      },
    ]);
  });

  it("gives the wording inputs: the page's place and the file's type", () => {
    const files = [file(1, { format: "pdf", pageCount: 4, documentType: "pharmacy-bill" })];
    const pages = [1, 2, 3, 4].map((n) => page(1, n));
    const slots = slotsInGivenOrder({ documentId: DOC }, files, pages);
    expect(wordingOf(slots, pageId(1, 4))).toEqual({
      pageNumber: 4,
      documentType: "pharmacy-bill",
    });
    expect(wordingOf(slots, pageId(9, 9))).toBeUndefined();
  });

  it("raises nothing for a skipped, replaced or read page", () => {
    const held = file(1, { format: "pdf", pageCount: 1 });
    expect(
      awaitsReupload({
        page: page(1, 1, { reuploadRequested: true, reuploadSkipped: true }),
        file: held,
      }),
    ).toBe(false);
    expect(awaitsReupload({ page: page(1, 1, { reuploadRequested: false }), file: held })).toBe(
      false,
    );
    expect(awaitsReupload({ page: page(1, 1, { reuploadRequested: true }), file: held })).toBe(
      true,
    );
  });
});

describe("a document's prompts (BR7.5)", () => {
  it("raises out-of-order with the order used once every page has a result", () => {
    const typed = { documentType: "interim-bill", typeSource: "printed-title" } as const;
    const files = [file(1, typed), file(2, typed), file(3, typed), file(4, typed)];
    const pages = [3, 1, 4, 2].map((p, i) => page(i + 1, 1, { printedPage: p, printedTotal: 4 }));
    const order = pageOrder(
      slotsInGivenOrder({ documentId: DOC }, files, pages).map((s) => s.page),
    );
    const document = { documentId: DOC, orderChanged: order.changed, pageOrder: order.order };
    const slots = slotsInOrderUsed(document, files, pages);
    expect(documentPrompts(document, slots, files)).toEqual([
      { documentId: DOC, prompt: "out-of-order", orderUsed: [1, 2, 3, 4] },
    ]);
  });

  it("raises one confirm-type for an untyped document, and not-a-hospital-document per file", () => {
    const files = [
      file(1),
      file(2, { notAHospitalDocument: true, documentType: "not-a-hospital-document" }),
    ];
    const pages = [page(1, 1), page(2, 1)];
    const slots = slotsInGivenOrder({ documentId: DOC }, files, pages);
    const prompts = documentPrompts({ documentId: DOC, orderChanged: false }, slots, files);
    expect(prompts).toEqual([
      { documentId: DOC, fileId: fileId(2), prompt: "not-a-hospital-document" },
      { documentId: DOC, prompt: "confirm-type" },
    ]);
  });

  it("raises no confirm-type before every page has a result, and none after a Keep", () => {
    const files = [
      file(1, { notAHospitalDocument: true, keptByFamily: true, documentType: "final-bill" }),
    ];
    const pages = [page(1, 1, { readState: "waiting" })];
    const slots = slotsInGivenOrder({ documentId: DOC }, files, pages);
    expect(documentPrompts({ documentId: DOC, orderChanged: false }, slots, files)).toEqual([]);
  });
});

describe("password attempts (BR5.2, BR5.3)", () => {
  it("answers 4, 3, 2, 1 after one to four wrong passwords, then uses them up", () => {
    expect(PASSWORD_ATTEMPTS).toBe(5);
    expect([0, 1, 2, 3, 4].map((n) => afterWrongPassword(n).attemptsLeft)).toEqual([4, 3, 2, 1, 0]);
    expect(afterWrongPassword(3).used).toBe(false);
    expect(afterWrongPassword(4)).toEqual({ wrongPasswordCount: 5, attemptsLeft: 0, used: true });
  });

  it("never counts past 5 or below 0", () => {
    expect(afterWrongPassword(5).wrongPasswordCount).toBe(5);
    expect(attemptsLeft(9)).toBe(0);
    expect(attemptsLeft(-2)).toBe(5);
    expect(attemptsLeft(0)).toBe(5);
  });
});
