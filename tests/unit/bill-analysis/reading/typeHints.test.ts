// Change note CN-DI1 (document-intake code-generation Step 30): the reader reports the heading
// printed at the top of page 1 and whether it found anything of a hospital document; the reader
// gateway and the recorded-output adapter accept both; `readPage` hands them back for page 1 only
// and never stores the title; a one-page PDF part is accepted as a page. Synthetic text only.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { newId } from "@/contracts/server/ids/newId";
import { ExtractionResult, PageReading } from "@/contracts/server/schemas/shapes";
import { layoutPage, MAX_TITLE_CHARS, titleOf, type Token } from "@/reader/src/layout.ts";
import { handlePage, type ReaderVersions } from "@/reader/src/reader.ts";
import { createTempArea } from "@/reader/src/tempDir.ts";
import type { Engines } from "@/reader/src/engines.types.ts";
import { checkPageBytes } from "@/units/bill-analysis/reading/pageChecks";
import { readPage, typeHints } from "@/units/bill-analysis/reading/readPage";
import { RecordedOutputAdapter } from "@/units/bill-analysis/reading/recordedOutputAdapter";
import { answering, pageInput, testParts } from "../deps";

const tok = (text: string, x: number, y: number): Token => ({
  text,
  x,
  y,
  w: text.length * 5,
  h: 10,
  confidence: 1,
});
const PAGE = { width: 600, height: 800 };

const reading = (more: Record<string, unknown> = {}) => ({
  readerName: "recorded-output",
  readerVersion: "1",
  pageNumber: 1,
  legibility: 0.95,
  headerFields: [],
  lineItems: [],
  totals: [],
  dischargeSummaryFields: [],
  unreadLines: [],
  ...more,
});

describe("the reader's heading and content flag (CN-DI1)", () => {
  const billPage = [
    tok("SAMPLE CARE HOSPITAL (SYNTHETIC)", 10, 10),
    tok("FINAL BILL", 10, 30),
    tok("Bill No: SYN-1", 10, 60),
    tok("SYNTHETIC TITLE AFTER FIELDS", 10, 90),
  ];

  it("joins the plain rows above the first field into page 1's title", () => {
    const result = layoutPage(billPage, { ...PAGE, pageNumber: 1 });
    expect(result.printedTitle).toBe("SAMPLE CARE HOSPITAL (SYNTHETIC) FINAL BILL");
    expect(result.contentFound).toBe(true);
  });

  it("gives no title on any other page", () => {
    expect(layoutPage(billPage, { ...PAGE, pageNumber: 2 }).printedTitle).toBeUndefined();
  });

  it("finds no content on a photo of a street, but still reports its heading", () => {
    const street = [tok("MAIN STREET", 10, 10), tok("BUS STOP 12", 10, 40)];
    const result = layoutPage(street, { ...PAGE, pageNumber: 1 });
    expect(result.contentFound).toBe(false);
    expect(result.printedTitle).toBe("MAIN STREET BUS STOP 12");
  });

  it("counts a page marker or a table as content, and a page with no text as none", () => {
    expect(layoutPage([tok("Page 2 of 3", 10, 10)], { ...PAGE, pageNumber: 2 }).contentFound).toBe(
      true,
    );
    const empty = layoutPage([], { ...PAGE, pageNumber: 1 });
    expect(empty.contentFound).toBe(false);
    expect(empty.printedTitle).toBeUndefined();
  });

  it("keeps a title to 80 characters: whole rows while they fit, else the first row cut", () => {
    expect(titleOf(["A".repeat(100)])).toBe("A".repeat(MAX_TITLE_CHARS));
    expect(titleOf(["FINAL BILL", "B".repeat(75)])).toBe("FINAL BILL");
    expect(titleOf(["12345", "  Receipt  "])).toBe("Receipt");
    expect(titleOf(["---", "2026"])).toBeUndefined();
  });

  it("puts both on the reading handPage answers", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "hbc-reader-hint-"));
    try {
      const engines: Engines = {
        async openPdf() {
          return {
            numPages: 1,
            textTokens: async () => ({ tokens: billPage, width: 595, height: 842 }),
            renderPng: async () => new Uint8Array(),
            close: async () => undefined,
          };
        },
        ocr: async () => ({ tokens: [] }),
        close: async () => undefined,
      };
      const versions: ReaderVersions = {
        pdf: { name: "pdfjs-text", version: "6.5.438" },
        ocr: { name: "tesseract-js", version: "7.0.0" },
      };
      const answer = await handlePage(
        {
          pageNumber: 1,
          documentType: "unclassified-bill",
          pageImage: new TextEncoder().encode("%PDF-1.7"),
        },
        engines,
        versions,
        createTempArea(root),
      );
      expect(answer).toMatchObject({
        ok: true,
        reading: {
          printedTitle: "SAMPLE CARE HOSPITAL (SYNTHETIC) FINAL BILL",
          contentFound: true,
        },
      });
      if (answer.ok) expect(PageReading.safeParse(answer.reading).success).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the C3 shapes and the adapters (CN-DI1)", () => {
  it("accepts both fields on a reading and an extraction result, and refuses an 81-character title", () => {
    expect(
      PageReading.safeParse(reading({ printedTitle: "Final Bill", contentFound: true })).success,
    ).toBe(true);
    expect(PageReading.safeParse(reading({ printedTitle: "X".repeat(81) })).success).toBe(false);
    const result = {
      extractionId: newId("ExtractionId"),
      pageId: newId("PageId"),
      state: "read",
      lineCount: 0,
      printedTitle: "Final Bill",
      contentFound: false,
    };
    expect(ExtractionResult.safeParse(result).success).toBe(true);
    expect(ExtractionResult.safeParse({ ...result, printedTitle: "" }).success).toBe(false);
  });

  it("gives the title for page 1 only, and the content flag on every page", () => {
    const hints = { printedTitle: "Final Bill", contentFound: true };
    expect(typeHints(hints, 1)).toEqual(hints);
    expect(typeHints(hints, 2)).toEqual({ contentFound: true });
    expect(typeHints({}, 1)).toEqual({});
  });

  it("hands both back from readPage and keeps no title in the stored reading", async () => {
    const parts = await testParts(
      answering(async () => ({
        ok: true,
        value: reading({ printedTitle: "SYNTHETIC FINAL BILL", contentFound: true }),
      })),
    );
    const input = pageInput(parts, new TextEncoder().encode("%PDF-1.7 synthetic one-page part"));
    const result = await readPage(parts, input as never);
    expect(result.ok && result.value).toMatchObject({
      state: "read",
      printedTitle: "SYNTHETIC FINAL BILL",
      contentFound: true,
    });
    const stored = await parts.store.listPageReadings(input.sessionId as never);
    expect(stored.ok && JSON.stringify(stored.value)).not.toContain("SYNTHETIC FINAL BILL");
    const second = await readPage(parts, {
      ...input,
      pageId: newId("PageId"),
      pageNumber: 2,
    } as never);
    expect(second.ok && second.value).not.toHaveProperty("printedTitle");
  });

  it("lets the recorded-output adapter answer a recording that carries both", async () => {
    const page = new TextEncoder().encode("%PDF-1.7 synthetic recorded part");
    const { createHash } = await import("node:crypto");
    const digest = createHash("sha256").update(page).digest("hex");
    const adapter = new RecordedOutputAdapter({
      [digest]: {
        kind: "reading",
        reading: reading({ printedTitle: "Receipt", contentFound: true }),
      } as never,
    });
    const answer = await adapter.readPage({ pageImage: page, pageNumber: 1, documentType: "x" });
    expect(answer.ok && answer.value).toMatchObject({
      printedTitle: "Receipt",
      contentFound: true,
    });
  });

  it("accepts a one-page PDF part as a page (section 2a)", () => {
    expect(checkPageBytes(new TextEncoder().encode("%PDF-1.7\n1 0 obj"))).toEqual({
      ok: true,
      value: "pdf",
    });
  });
});
