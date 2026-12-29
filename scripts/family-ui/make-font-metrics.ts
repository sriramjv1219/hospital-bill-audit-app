/*
 * Generates `units/family-ui/pdf/fontMetrics.ts`, the letter widths of the PDF's built-in Helvetica
 * and Helvetica Bold for the WinAnsi character set (family-ui code generation Step 40; the founder's
 * PDF fonts decision of 2026-12-29). No font file is read, shipped or fetched: the widths are the
 * standard 14-font metrics that the installed `pdfjs-dist` (Apache-2.0) carries in its source, in
 * `build/pdf.worker.mjs` (`src/core/metrics.js` and `WinAnsiEncoding`). The script reads that file
 * as text and accepts it only when every line of both metric blocks has the one expected form, so a
 * changed `pdfjs-dist` stops the script instead of producing a wrong table. The Unicode character
 * of each WinAnsi code comes from the platform's own `windows-1252` decoder.
 *
 *   npx tsx scripts/family-ui/make-font-metrics.ts           writes the table
 *   npx tsx scripts/family-ui/make-font-metrics.ts --check   fails when the committed table differs
 *
 * `tests/unit/family-ui/pdf/fonts.test.ts` runs the same generation and compares it with the
 * committed file.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
/** The installed pdfjs-dist package folder. */
export const PDFJS_DIR = path.join(ROOT, "node_modules/pdfjs-dist");
/** The generated table. */
export const METRICS_FILE = path.join(ROOT, "units/family-ui/pdf/fontMetrics.ts");

/** The two fonts read, by their names in pdf.js's metrics table. */
export const FONT_NAMES = ["Helvetica", "Helvetica-Bold"] as const;

/** Glyph name → width (1/1000 em) of one font. */
export type GlyphWidths = ReadonlyMap<string, number>;

/** What the script reads from `pdfjs-dist`. */
export interface PdfjsMetrics {
  readonly version: string;
  readonly winAnsi: readonly string[];
  readonly widths: Readonly<Record<(typeof FONT_NAMES)[number], GlyphWidths>>;
}

/** Fails the generation with a reason (the caller stops; nothing is written). */
export class MetricsReadError extends Error {
  constructor(reason: string) {
    super(`font metrics could not be read from pdfjs-dist: ${reason}`);
    this.name = "MetricsReadError";
  }
}

/** The body of `t["<name>"] = getLookupTableFactory(function (t) { … });` as its lines. */
function metricBlock(source: string, name: string): string[] {
  const opener =
    name === "Helvetica"
      ? "  t.Helvetica = getLookupTableFactory(function (t) {\n"
      : `  t["${name}"] = getLookupTableFactory(function (t) {\n`;
  const metricsAt = source.indexOf("const getMetrics = getLookupTableFactory(function (t) {");
  if (metricsAt < 0) throw new MetricsReadError("the metrics table was not found");
  const start = source.indexOf(opener, metricsAt);
  if (start < 0) throw new MetricsReadError(`the ${name} block was not found`);
  const bodyAt = start + opener.length;
  const end = source.indexOf("\n  });\n", bodyAt);
  if (end < 0) throw new MetricsReadError(`the ${name} block has no end`);
  return source
    .slice(bodyAt, end + 1)
    .split("\n")
    .slice(0, -1);
}

const ENTRY = /^ {4}t(?:\.([A-Za-z][A-Za-z0-9]*)|\["([A-Za-z][A-Za-z0-9.-]*)"\]) = (\d{1,4});$/;

/** Parses one metric block; every line must be one `t.<glyph> = <width>;` entry. */
export function parseMetricBlock(lines: readonly string[], name: string): GlyphWidths {
  const widths = new Map<string, number>();
  for (const line of lines) {
    const match = ENTRY.exec(line);
    if (!match) throw new MetricsReadError(`unexpected line in the ${name} block: ${line.trim()}`);
    const glyph = match[1] ?? match[2]!;
    if (widths.has(glyph)) throw new MetricsReadError(`${glyph} appears twice in ${name}`);
    widths.set(glyph, Number(match[3]));
  }
  if (widths.size < 200) throw new MetricsReadError(`only ${widths.size} glyphs in ${name}`);
  return widths;
}

/** The 256 glyph names of pdf.js's `WinAnsiEncoding` array. */
export function parseWinAnsi(source: string): string[] {
  const match = /^const WinAnsiEncoding = (\[[^\]\n]*\]);$/m.exec(source);
  if (!match) throw new MetricsReadError("WinAnsiEncoding was not found");
  const names: unknown = JSON.parse(match[1]!);
  if (!Array.isArray(names) || names.length !== 256 || !names.every((n) => typeof n === "string")) {
    throw new MetricsReadError("WinAnsiEncoding is not 256 glyph names");
  }
  return names as string[];
}

/** Reads the metrics from the installed `pdfjs-dist`. */
export function readPdfjsMetrics(dir: string = PDFJS_DIR): PdfjsMetrics {
  const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as {
    name?: string;
    version?: string;
    license?: string;
  };
  if (pkg.name !== "pdfjs-dist" || typeof pkg.version !== "string") {
    throw new MetricsReadError("the package is not pdfjs-dist");
  }
  if (pkg.license !== "Apache-2.0") throw new MetricsReadError("the licence is not Apache-2.0");
  const source = readFileSync(path.join(dir, "build/pdf.worker.mjs"), "utf8");
  return {
    version: pkg.version,
    winAnsi: parseWinAnsi(source),
    widths: {
      Helvetica: parseMetricBlock(metricBlock(source, "Helvetica"), "Helvetica"),
      "Helvetica-Bold": parseMetricBlock(metricBlock(source, "Helvetica-Bold"), "Helvetica-Bold"),
    },
  };
}

/** One WinAnsi code the PDF writes: its byte, its character and the glyph it names. */
export interface WinAnsiCode {
  readonly code: number;
  readonly char: string;
  readonly glyph: string;
}

/**
 * The codes 32 to 255 whose `windows-1252` character is a real character: the undefined codes
 * (which pdf.js names "bullet" but which decode to a C1 control) and DEL are left out, so no
 * character is ever written with a code a reader may draw differently.
 */
export function winAnsiCodes(winAnsi: readonly string[]): WinAnsiCode[] {
  const decoder = new TextDecoder("windows-1252");
  const codes: WinAnsiCode[] = [];
  for (let code = 32; code < 256; code += 1) {
    const glyph = winAnsi[code] ?? "";
    const char = decoder.decode(Uint8Array.of(code));
    const point = char.codePointAt(0)!;
    if (glyph === "" || point === 0x7f || (point >= 0x80 && point <= 0x9f)) continue;
    codes.push({ code, char, glyph });
  }
  return codes;
}

/** The widths of one font for each code, 0 where the code is not written. */
function widthTable(codes: readonly WinAnsiCode[], widths: GlyphWidths, font: string): number[] {
  const table = new Array<number>(256).fill(0);
  for (const { code, glyph } of codes) {
    const width = widths.get(glyph);
    if (width === undefined) throw new MetricsReadError(`${font} has no width for ${glyph}`);
    table[code] = width;
  }
  return table;
}

function rows(values: readonly number[]): string {
  const lines: string[] = [];
  for (let i = 0; i < values.length; i += 16) {
    lines.push(`  ${values.slice(i, i + 16).join(", ")},`);
  }
  return lines.join("\n");
}

/** The generated TypeScript source of `fontMetrics.ts`. */
export function fontMetricsSource(metrics: PdfjsMetrics = readPdfjsMetrics()): string {
  const codes = winAnsiCodes(metrics.winAnsi);
  const regular = widthTable(codes, metrics.widths.Helvetica, "Helvetica");
  const bold = widthTable(codes, metrics.widths["Helvetica-Bold"], "Helvetica-Bold");
  const moved = codes
    .filter(({ code, char }) => char.codePointAt(0) !== code)
    .map(({ code, char }) => `  [0x${char.codePointAt(0)!.toString(16)}, 0x${code.toString(16)}],`);
  return `// GENERATED by scripts/family-ui/make-font-metrics.ts from pdfjs-dist ${metrics.version} (Apache-2.0).
// Do not edit: run \`npx tsx scripts/family-ui/make-font-metrics.ts\` and commit the result.
// The letter widths (1/1000 em) of the PDF's built-in Helvetica and Helvetica Bold for each WinAnsi
// code; 0 marks a code the PDF never writes. No font file is shipped (PDF fonts decision, 2026-12-29).

/** The pdfjs-dist version the widths were read from. */
export const METRICS_SOURCE = "pdfjs-dist ${metrics.version}";

/** Helvetica widths by WinAnsi code. */
export const HELVETICA_WIDTHS: readonly number[] = [
${rows(regular)}
];

/** Helvetica Bold widths by WinAnsi code. */
export const HELVETICA_BOLD_WIDTHS: readonly number[] = [
${rows(bold)}
];

/**
 * The characters whose WinAnsi code is not their own code point (\`windows-1252\` 0x80 to 0x9F), as
 * [code point, code]. Every other written code is its own Latin-1 code point.
 */
export const WIN_ANSI_MOVED: readonly (readonly [number, number])[] = [
${moved.join("\n")}
];
`;
}

function main(): void {
  const check = process.argv.includes("--check");
  let source: string;
  try {
    source = fontMetricsSource();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }
  if (check) {
    const committed = readFileSync(METRICS_FILE, "utf8");
    if (committed !== source) {
      process.stderr.write(`${path.relative(ROOT, METRICS_FILE)} is out of date; regenerate it\n`);
      process.exit(1);
    }
    process.stdout.write("font metrics up to date\n");
    return;
  }
  writeFileSync(METRICS_FILE, source);
  process.stdout.write(`wrote ${path.relative(ROOT, METRICS_FILE)}\n`);
}

if (require.main === module) main();
