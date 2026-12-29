// family-ui code generation Step 40 (the founder's PDF fonts decision of 2026-12-29): the committed
// Helvetica and Helvetica Bold width table is exactly what the script reads from the installed
// pdfjs-dist; the script refuses a metrics source it does not recognise; the text encoder, the
// measure and the line wrapping use the table. No font file is read or written by anything here.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  fontMetricsSource,
  METRICS_FILE,
  MetricsReadError,
  parseMetricBlock,
  parseWinAnsi,
  readPdfjsMetrics,
  winAnsiCodes,
} from "@/scripts/family-ui/make-font-metrics";
import {
  cleanText,
  MISSING_CODE,
  pdfLiteral,
  showText,
  textWidth,
  toRuns,
  winAnsiCode,
  wrapText,
} from "@/units/family-ui/pdf/fonts";
import {
  HELVETICA_BOLD_WIDTHS,
  HELVETICA_WIDTHS,
  METRICS_SOURCE,
} from "@/units/family-ui/pdf/fontMetrics";
import { RUPEE, RUPEE_CODE, RUPEE_WIDTH } from "@/units/family-ui/pdf/rupee";

const code = (c: string) => c.charCodeAt(0);

describe("the committed width table", () => {
  it("equals the script's output from the installed pdfjs-dist", () => {
    expect(readFileSync(METRICS_FILE, "utf8")).toBe(fontMetricsSource());
  });

  it("names the installed pdfjs-dist version", () => {
    const installed = JSON.parse(
      readFileSync(path.resolve("node_modules/pdfjs-dist/package.json"), "utf8"),
    ) as { version: string };
    expect(METRICS_SOURCE).toBe(`pdfjs-dist ${installed.version}`);
    expect(readFileSync(METRICS_FILE, "utf8")).toContain(`pdfjs-dist ${installed.version}`);
  });

  it("agrees with pdfjs-dist glyph by glyph for every written code", () => {
    const metrics = readPdfjsMetrics();
    for (const { code: c, glyph } of winAnsiCodes(metrics.winAnsi)) {
      expect(HELVETICA_WIDTHS[c]).toBe(metrics.widths.Helvetica.get(glyph));
      expect(HELVETICA_BOLD_WIDTHS[c]).toBe(metrics.widths["Helvetica-Bold"].get(glyph));
    }
  });

  it("spot-checks known Helvetica widths", () => {
    // The standard 14-font metrics: space 278, every figure 556 in both weights, A 667 and 722.
    expect(HELVETICA_WIDTHS[code(" ")]).toBe(278);
    expect(HELVETICA_WIDTHS[code("A")]).toBe(667);
    expect(HELVETICA_BOLD_WIDTHS[code("A")]).toBe(722);
    for (const digit of "0123456789") {
      expect(HELVETICA_WIDTHS[code(digit)]).toBe(556);
      expect(HELVETICA_BOLD_WIDTHS[code(digit)]).toBe(556);
    }
  });

  it("writes no width for the codes the PDF never uses", () => {
    for (const unused of [0, 0x1f, 0x7f, 0x81, 0x8d, 0x8f, 0x90, 0x9d]) {
      expect(HELVETICA_WIDTHS[unused]).toBe(0);
      expect(HELVETICA_BOLD_WIDTHS[unused]).toBe(0);
    }
    expect(HELVETICA_WIDTHS).toHaveLength(256);
  });
});

describe("the script refuses what it does not recognise", () => {
  it("refuses a metric block with a line of another form", () => {
    expect(() =>
      parseMetricBlock(["    t.space = 278;", "    t.A = width();"], "Helvetica"),
    ).toThrow(MetricsReadError);
  });

  it("refuses a block naming a glyph twice, and a block that is too small", () => {
    expect(() => parseMetricBlock(["    t.A = 1;", "    t.A = 2;"], "Helvetica")).toThrow(/twice/);
    expect(() => parseMetricBlock(["    t.A = 1;"], "Helvetica")).toThrow(/only 1 glyphs/);
  });

  it("refuses a WinAnsi table that is missing or not 256 names", () => {
    expect(() => parseWinAnsi("const Other = [];")).toThrow(/not found/);
    expect(() => parseWinAnsi('const WinAnsiEncoding = ["a"];')).toThrow(/256/);
  });

  it("refuses a package that is not pdfjs-dist under Apache-2.0", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "hbc-metrics-"));
    try {
      mkdirSync(path.join(dir, "build"));
      writeFileSync(path.join(dir, "build/pdf.worker.mjs"), "");
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ name: "pdfjs-dist", version: "1", license: "MIT" }),
      );
      expect(() => readPdfjsMetrics(dir)).toThrow(/licence/);
      writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "other" }));
      expect(() => readPdfjsMetrics(dir)).toThrow(/not pdfjs-dist/);
      writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify({ name: "pdfjs-dist", version: "1", license: "Apache-2.0" }),
      );
      expect(() => readPdfjsMetrics(dir)).toThrow(MetricsReadError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("encoding text for the built-in fonts", () => {
  it("maps Latin-1 and the moved windows-1252 characters to their codes", () => {
    expect(winAnsiCode("a")).toBe(0x61);
    expect(winAnsiCode("é")).toBe(0xe9);
    expect(winAnsiCode("€")).toBe(0x80);
    expect(winAnsiCode("\u2014")).toBe(0x97);
    expect(winAnsiCode("\u2018")).toBe(0x91);
  });

  it("has no code for ₹, Devanagari, emoji or control characters", () => {
    for (const char of [RUPEE, "द", "\u{1F600}", "\u0007", "\u0081"]) {
      expect(winAnsiCode(char)).toBeUndefined();
    }
  });

  it("splits ₹ into its own runs and draws a missing character as ?", () => {
    expect(toRuns("Total ₹1,20,000 देव")).toEqual([
      { rupee: false, codes: [...Array.from("Total ")].map(code) },
      { rupee: true, codes: [RUPEE_CODE] },
      { rupee: false, codes: [...Array.from("1,20,000 "), ..."???"].map(code) },
    ]);
    expect(MISSING_CODE).toBe(code("?"));
  });

  it("cleans text: NFC, one space for any white space, control characters dropped", () => {
    expect(cleanText("  e\u0301\t\n line\u0007two  ")).toBe("é line two");
  });

  it("measures with the table, and ₹ as wide as a figure", () => {
    expect(RUPEE_WIDTH).toBe(HELVETICA_WIDTHS[code("0")]);
    expect(textWidth("₹1", 10, "regular")).toBeCloseTo((RUPEE_WIDTH + 556) / 100);
    expect(textWidth("AA", 10, "bold")).toBeCloseTo((2 * 722) / 100);
    expect(textWidth("AA", 10, "regular")).toBeCloseTo((2 * 667) / 100);
  });

  it("wraps lines within the width, using the table", () => {
    const text = "Room rent charged twice for the same day on the final bill (made up)";
    const lines = wrapText(text, 120, 10, "regular");
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join(" ")).toBe(text);
    for (const line of lines) expect(textWidth(line, 10, "regular")).toBeLessThanOrEqual(120);
    // A narrower bold face wraps no later than the regular one.
    expect(wrapText(text, 120, 10, "bold").length).toBeGreaterThanOrEqual(lines.length);
  });

  it("breaks a word longer than the line, and answers one empty line for no text", () => {
    const long = "X".repeat(80);
    const lines = wrapText(long, 100, 10, "regular");
    expect(lines.join("")).toBe(long);
    for (const line of lines) expect(textWidth(line, 10, "regular")).toBeLessThanOrEqual(100);
    expect(wrapText("   ", 100, 10, "regular")).toEqual([""]);
  });

  it("writes literal strings in ASCII with the delimiters escaped", () => {
    expect(pdfLiteral([...Array.from("a(b)c\\")].map(code))).toBe("(a\\(b\\)c\\\\)");
    expect(pdfLiteral([0x80, 1, 0xe9])).toBe("(\\200\\001\\351)");
  });

  it("switches to the ₹ font of the same weight for the sign only", () => {
    expect(showText("₹5", 10, "regular")).toBe("/F3 10 Tf (\\001) Tj /F1 10 Tf (5) Tj");
    expect(showText("₹5", 10, "bold")).toBe("/F4 10 Tf (\\001) Tj /F2 10 Tf (5) Tj");
  });
});
