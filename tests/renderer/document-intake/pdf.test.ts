// Cutting PDFs in both forms (document-intake code-generation Step 16; BR3.7, NFR4.1, NFR7.16):
// synthetic PDFs of 1, 10 and 60 pages at 1 MB, 5 MB and 25,000,000 bytes, made at test time,
// each cut into one-page parts that keep their page text; the inspect mode; page limits and a
// replacement allowed one page; and the producer-style PDFs, each passing. Synthetic files only.
import {
  browserPrintPdf,
  formFieldsPdf,
  pageLines,
  reportWriterPdf,
  scannedPdf,
  taggedPdf,
  textPdf,
} from "@/scripts/document-intake/make-fixtures";
import { cut, describeForms, keysBesidesOriginal, pdfTexts } from "./intakeHarness";

jest.setTimeout(300_000);

const MB = 1_000_000;
const SIZES = [1 * MB, 5 * MB, 25_000_000] as const;
const PAGES = [1, 10, 60] as const;

describeForms("cutting synthetic PDFs", (form) => {
  for (const pages of PAGES) {
    for (const bytes of SIZES) {
      it(`cuts ${pages} page(s) at ${bytes.toLocaleString("en")} bytes into parts that keep their text`, async () => {
        const file = textPdf(pages, { bytes });
        expect(file.byteLength).toBe(bytes);
        const { answer, parts } = await cut(form.transport(), file);
        expect(answer.outcome).toMatchObject({
          kind: "ok",
          format: "pdf",
          pageCount: pages,
          encrypted: false,
        });
        expect(parts).toHaveLength(pages);
        const read = pdfTexts(parts);
        read.forEach((part, i) => {
          expect(part.pages).toBe(1);
          for (const line of pageLines(i + 1, pages)) expect(part.texts[0]).toContain(line);
        });
        if (answer.outcome.kind === "ok") expect(answer.outcome.text).toContain("FINAL BILL");
      });
    }
  }

  it("inspects without making parts: format, page count and page-1 text only", async () => {
    const { answer, store } = await cut(form.transport(), textPdf(12), { mode: "intake-inspect" });
    expect(answer.outcome).toMatchObject({ kind: "ok", format: "pdf", pageCount: 12, parts: [] });
    if (answer.outcome.kind === "ok") {
      expect(answer.outcome.text).toContain("FINAL BILL");
      expect([...answer.outcome.text].length).toBeLessThanOrEqual(500);
    }
    expect(keysBesidesOriginal(store)).toEqual([]);
  });

  it("refuses more pages than allowed, with the page count, and keeps no part", async () => {
    const over = await cut(form.transport(), textPdf(61));
    expect(over.answer.outcome).toEqual({ kind: "too-many-pages", pageCount: 61 });
    expect(keysBesidesOriginal(over.store)).toEqual([]);
    const replacement = await cut(form.transport(), textPdf(2), { maxPages: 1 });
    expect(replacement.answer.outcome).toEqual({ kind: "too-many-pages", pageCount: 2 });
  });

  it("cuts a one-page replacement when one page is allowed", async () => {
    const { answer, parts } = await cut(form.transport(), textPdf(1), { maxPages: 1 });
    expect(answer.outcome).toMatchObject({ kind: "ok", pageCount: 1 });
    expect(parts).toHaveLength(1);
  });

  it("cuts the same file into the same bytes twice", async () => {
    const file = textPdf(3);
    const first = await cut(form.transport(), file);
    const second = await cut(form.transport(), file);
    expect(second.parts.map((p) => Buffer.from(p).toString("hex"))).toEqual(
      first.parts.map((p) => Buffer.from(p).toString("hex")),
    );
  });

  describe("producer-style PDFs", () => {
    const producers = [
      ["word-processor tagged", taggedPdf, "FINAL BILL"],
      ["browser print", browserPrintPdf, "INTERIM BILL"],
      ["report writer with /PieceInfo", reportWriterPdf, "FINAL BILL"],
      ["scanned (a picture only)", scannedPdf, ""],
      ["form fields", formFieldsPdf, "DISCHARGE SUMMARY"],
    ] as const;
    for (const [name, make, title] of producers) {
      it(`passes the ${name} PDF`, async () => {
        const { answer, parts } = await cut(form.transport(), make());
        expect(answer.outcome).toMatchObject({ kind: "ok", format: "pdf", pageCount: 1 });
        expect(parts).toHaveLength(1);
        const [read] = pdfTexts(parts);
        expect(read.pages).toBe(1);
        if (title) expect(read.texts[0]).toContain(title);
      });
    }
  });
});
