// family-ui code generation Step 40 (W20 steps 3 and 4; NFR8.4; AC5.4.10; the founder's PDF fonts
// decision of 2026-12-29): the writer's file is valid PDF 1.4 whose cross-reference table points at
// every object; it holds no script or action and no embedded font file, only the two built-in
// Helvetica fonts and our ₹ font with its Unicode map; the file names carry only the IST date.
import { buildReportPdf } from "@/units/family-ui/pdf";
import {
  asciiBytes,
  istIsoDate,
  joinParts,
  letterFileName,
  pdfBlob,
  PdfWriter,
  reportFileName,
} from "@/units/family-ui/pdf/writer";
import { fullReport } from "../../../fixtures/synthetic/family-ui/reports";
import { bytesOf, latin1, PDF_READ_TIMEOUT_MS, readPdfs } from "./pdfHarness";

const noYield = () => Promise.resolve();

function onePage(content = "BT /F1 10 Tf 56 700 Td (Synthetic) Tj ET"): string {
  const writer = new PdfWriter();
  writer.addPage(content);
  return latin1(joinParts(writer.finish("Synthetic", (n) => `BT (${n}) Tj ET`)));
}

describe("the file's structure", () => {
  it("starts with the PDF 1.4 header and ends with the trailer", () => {
    const pdf = onePage();
    expect(pdf.startsWith("%PDF-1.4\n")).toBe(true);
    expect(pdf.endsWith("%%EOF\n")).toBe(true);
    expect(pdf).toMatch(/trailer\n<< \/Size \d+ \/Root 1 0 R \/Info 11 0 R >>/);
  });

  it("points every cross-reference entry and startxref at the right place", () => {
    const pdf = onePage();
    const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(pdf)![1]);
    expect(pdf.slice(startxref, startxref + 4)).toBe("xref");
    const table = /xref\n0 (\d+)\n([\s\S]*?)trailer/.exec(pdf)!;
    const entries = table[2]!.trim().split("\n").slice(1);
    expect(entries).toHaveLength(Number(table[1]) - 1);
    entries.forEach((entry, i) => {
      const offset = Number(entry.slice(0, 10));
      expect(pdf.slice(offset).startsWith(`${i + 1} 0 obj\n`)).toBe(true);
    });
  });

  it("gives every stream its exact length", () => {
    const pdf = onePage();
    for (const match of pdf.matchAll(/<< \/Length (\d+)[^>]*>>\nstream\n/g)) {
      const start = match.index! + match[0].length;
      expect(pdf.slice(start + Number(match[1]), start + Number(match[1]) + 10)).toBe(
        "\nendstream",
      );
    }
  });

  it("refuses a second finish, a page after finishing and a file with no page", () => {
    const writer = new PdfWriter();
    expect(() => writer.finish("x", () => "")).toThrow(/needs a page/);
    writer.addPage("");
    writer.finish("x", () => "");
    expect(() => writer.addPage("")).toThrow(/finished/);
    expect(() => writer.finish("x", () => "")).toThrow(/finished/);
  });

  it("writes ASCII only", () => {
    expect(() => asciiBytes("₹")).toThrow(RangeError);
    expect(asciiBytes("A\n")).toEqual(Uint8Array.of(65, 10));
  });

  it("answers a Blob of type application/pdf with the same bytes", async () => {
    const parts = [asciiBytes("%PDF-1.4\n"), asciiBytes("%%EOF\n")];
    const blob = pdfBlob(parts);
    expect(blob.type).toBe("application/pdf");
    expect(await bytesOf(blob)).toEqual(joinParts(parts));
  });
});

describe("what a built report holds", () => {
  let pdf = "";
  let bytes: Uint8Array = new Uint8Array();
  beforeAll(async () => {
    bytes = await bytesOf(await buildReportPdf(fullReport(), { yieldFn: noYield }));
    pdf = latin1(bytes);
  });

  it("has no script, action or link of any kind", () => {
    expect(pdf).not.toMatch(/\/JavaScript|\/JS\b|\/OpenAction|\/AA\b|\/Launch|\/URI|\/SubmitForm/);
  });

  it("embeds no font file", () => {
    expect(pdf).not.toMatch(/\/FontFile|\/FontDescriptor|\/Subtype \/TrueType|\/CIDFont/);
  });

  it("names the two built-in fonts and our ₹ font in two weights with its Unicode map", () => {
    expect(pdf).toContain("/BaseFont /Helvetica /Encoding /WinAnsiEncoding");
    expect(pdf).toContain("/BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding");
    expect(pdf.match(/\/Subtype \/Type3/g)).toHaveLength(2);
    expect(pdf).toContain("<01> <20B9>");
    expect(pdf.match(/\/ToUnicode 7 0 R/g)).toHaveLength(2);
  });

  it("is plain ASCII", () => {
    expect(bytes.every((b) => b <= 0x7e)).toBe(true);
  });

  it(
    "opens in pdf.js with errors stopping the read",
    () => {
      const [read] = readPdfs([bytes]);
      expect(read!.pages).toBeGreaterThanOrEqual(2);
    },
    PDF_READ_TIMEOUT_MS,
  );
});

describe("file names (AC5.4.10)", () => {
  it("uses the IST date, which can be the next day in UTC terms", () => {
    expect(istIsoDate(new Date("2026-12-29T18:29:59Z"))).toBe("2026-12-29");
    expect(istIsoDate(new Date("2026-12-29T18:30:00Z"))).toBe("2026-12-30");
  });

  it("names the report bill-check-YYYY-MM-DD.pdf and a letter letter-YYYY-MM-DD.pdf", () => {
    const now = new Date("2026-11-07T05:30:00Z");
    expect(reportFileName(now)).toBe("bill-check-2026-11-07.pdf");
    expect(letterFileName(now)).toBe("letter-2026-11-07.pdf");
    expect(reportFileName()).toMatch(/^bill-check-\d{4}-\d{2}-\d{2}\.pdf$/);
  });
});
