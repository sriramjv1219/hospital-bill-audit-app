// The text-only PDF writer (Q2 A; ADR-007, FR10.3, US5.4): a structurally valid PDF that
// carries the report text and every version, built without any network or server call.
import {
  buildReportPdf,
  buildTextPdf,
  pdfString,
  reportParagraphs,
  wrapText,
  WRAP_WIDTH,
  type ReportView,
} from "@/app/_skeleton/pdf";
import { TEXT } from "@/text/catalogue";

const REPORT: ReportView = {
  reportId: `rep_${"A".repeat(22)}`,
  revision: 1,
  kind: "stand-in-test-report",
  checks: [
    { checkId: "chk_duplicate-charges", outcome: "not-run" },
    { checkId: "chk_arithmetic-totals", outcome: "not-run" },
  ],
  findingCount: 0,
  ruleLibraryVersion: "stand-in-0",
  referenceDataVersions: { "reference-prices": "stand-in-0", "grievance-timelines": "stand-in-0" },
  generatedAt: "2026-11-22T10:00:00.000Z",
};

const text = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");

/** Checks the header, every cross-reference offset, the trailer and the end marker. */
function expectValidPdf(pdf: string) {
  expect(pdf.startsWith("%PDF-1.4\n")).toBe(true);
  expect(pdf.endsWith("%%EOF\n")).toBe(true);
  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(pdf)![1]);
  expect(pdf.slice(startxref, startxref + 5)).toBe("xref\n");
  const [, , countText] = /xref\n(\d+) (\d+)\n/.exec(pdf.slice(startxref))!;
  const count = Number(countText);
  const entries = pdf
    .slice(startxref)
    .split("\n")
    .slice(2, 2 + count);
  expect(entries[0]).toBe("0000000000 65535 f ");
  entries.slice(1).forEach((entry, i) => {
    const offset = Number(entry.slice(0, 10));
    expect(pdf.slice(offset, offset + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`);
  });
  expect(pdf).toMatch(new RegExp(`trailer\\n<< /Size ${count} /Root 1 0 R`));
  for (const match of pdf.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) {
    const start = match.index! + match[0].length;
    expect(pdf.slice(start + Number(match[1]), start + Number(match[1]) + 10)).toBe("\nendstream");
  }
}

describe("PDF writer", () => {
  it("escapes PDF string delimiters and replaces non-ASCII text", () => {
    expect(pdfString("a (b) \\ c")).toBe("a \\(b\\) \\\\ c");
    expect(pdfString("Loading… don’t – ₹")).toBe("Loading... don't - ?");
  });

  it("wraps at spaces and breaks over-long words", () => {
    expect(wrapText("")).toEqual([""]);
    const lines = wrapText(`${"word ".repeat(40)}${"x".repeat(WRAP_WIDTH + 5)}`);
    expect(lines.every((line) => line.length <= WRAP_WIDTH)).toBe(true);
    expect(lines.join(" ").replace(/\s+/g, " ")).toContain("word word");
  });

  it("builds a valid PDF with a correct cross-reference table", () => {
    expectValidPdf(text(buildTextPdf("Title", ["one", "two (2)"])));
  });

  it("paginates long text into several pages", () => {
    const pdf = text(
      buildTextPdf(
        "Long",
        Array.from({ length: 120 }, (_, i) => `line ${i}`),
      ),
    );
    expectValidPdf(pdf);
    expect(Number(/\/Count (\d+)/.exec(pdf)![1])).toBe(3);
    expect(text(buildTextPdf("Empty", []))).toContain("/Count 1");
  });

  it("carries the test-report label, every check and every version", () => {
    const pdf = text(buildReportPdf(REPORT));
    expectValidPdf(pdf);
    expect(pdf).toContain(TEXT["report.stub-label"]);
    expect(pdf).toContain("chk_duplicate-charges: Not run");
    expect(pdf).toContain("stand-in-0");
    expect(pdf).toContain("reference-prices stand-in-0, grievance-timelines stand-in-0");
    expect(reportParagraphs(REPORT)[0]).toBe("Hospital Bill Check - Test report");
  });

  it("stays far below the 200 KB PDF-tool limit and uses no network", () => {
    const fetchSpy = jest.fn();
    const original = globalThis.fetch;
    globalThis.fetch = fetchSpy as never;
    try {
      expect(buildReportPdf(REPORT).byteLength).toBeLessThan(200_000);
    } finally {
      globalThis.fetch = original;
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
