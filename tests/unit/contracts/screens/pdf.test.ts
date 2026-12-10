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
import markupReport from "@/tests/fixtures/synthetic/findings-report/report-content-markup.json";

/** A synthetic report whose first line description holds markup and script text (NFR7.6). */
const REPORT = markupReport as unknown as ReportView;
const MARKUP = markupReport.lineAppendix.rows[0].textAsRead;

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
    expect(pdfString("Loading… don’t – ₹1 ✓")).toBe("Loading... don't - Rs 1 ?");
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

  it("carries every part heading, the checks run and every version", () => {
    const pdf = text(buildReportPdf(REPORT));
    expectValidPdf(pdf);
    for (const key of [
      "report.part.limitations",
      "report.part.summary",
      "report.part.breakdown",
      "report.part.findings",
      "report.part.appendix",
      "report.checks-heading",
      "report.part.next-steps",
      "report.part.desk-summary",
      "report.part.disclaimers",
    ] as const)
      expect(pdf).toContain(`${TEXT[key]}:`);
    expect(pdf).toContain("The same charge appears more than once \\(chk_dup-01\\)");
    expect(pdf).toContain(`${TEXT["report.rule-version"]}: 1.2026-12-02`);
    expect(pdf).toContain(`${TEXT["report.reference-versions"]}: nppa-ceiling 2026-11`);
    expect(pdf).toContain(`${TEXT["report.content-version"]}: text-2026.12.2`);
    expect(pdf).toContain("Rs 1,650");
    expect(reportParagraphs(REPORT)[0]).toBe(`${TEXT["app.title"]} - ${TEXT["report.heading"]}`);
  });

  it("writes markup from the bill as literal text runs (NFR7.6)", () => {
    const paragraphs = reportParagraphs(REPORT);
    expect(paragraphs.some((p) => p.includes(MARKUP))).toBe(true);
    const pdf = text(buildReportPdf(REPORT));
    // The PDF writer wraps at spaces, so the script tag survives on one line, escaped only for
    // the PDF string delimiters.
    expect(pdf).toContain("<script>window.__markup=1</script><img");
    expect(pdf).toContain('onerror="window.__markup=2">');
    expect(pdf).not.toMatch(/\/JavaScript|\/JS\b|\/OpenAction|\/AA\b/);
  });

  it("shows the still-checking text for a part that is not ready", () => {
    const pending = {
      ...REPORT,
      lineAppendix: { ...REPORT.lineAppendix, state: "still-checking" },
    } as unknown as ReportView;
    const paragraphs = reportParagraphs(pending);
    const at = paragraphs.indexOf(`${TEXT["report.part.appendix"]}:`);
    // Only the still-checking text, then the next part: none of the rows is shown.
    expect(paragraphs.slice(at + 1, at + 3)).toEqual([TEXT["report.still-checking"], ""]);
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
