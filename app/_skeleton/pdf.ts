// A small text-only PDF writer (Q2 A): builds the stub report's PDF on the device, so
// nothing is sent back to the server (ADR-007, FR10.3; US5.4). Loaded only when the user
// taps "Download PDF". It writes PDF 1.4 with the standard Helvetica font, so no font is
// embedded or downloaded; text outside printable ASCII is replaced.
import { t } from "@/text/catalogue";

/** A4 in points, with the margins and type size the writer uses. */
const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const MARGIN = 56;
const FONT_SIZE = 11;
const LEADING = 15;
const LINES_PER_PAGE = Math.floor((PAGE_HEIGHT - 2 * MARGIN) / LEADING);
/** Characters per line at 11 pt Helvetica across the text width, kept conservative. */
export const WRAP_WIDTH = 86;

const REPLACEMENTS: Record<string, string> = {
  "…": "...",
  "‘": "'",
  "’": "'",
  "“": '"',
  "”": '"',
  "–": "-",
  "—": "-",
  " ": " ",
};

/** Text as printable ASCII, with the PDF string delimiters escaped. */
export function pdfString(text: string): string {
  const ascii = Array.from(text, (ch) => {
    if (REPLACEMENTS[ch]) return REPLACEMENTS[ch];
    const code = ch.charCodeAt(0);
    return code >= 0x20 && code <= 0x7e ? ch : "?";
  }).join("");
  return ascii.replace(/[\\()]/g, (ch) => `\\${ch}`);
}

/** Splits text into lines of at most `width` characters, breaking at spaces where it can. */
export function wrapText(text: string, width: number = WRAP_WIDTH): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let rest = word;
    while (rest.length > width) {
      if (current) lines.push(current);
      lines.push(rest.slice(0, width));
      current = "";
      rest = rest.slice(width);
    }
    if (!current) current = rest;
    else if (current.length + 1 + rest.length <= width) current = `${current} ${rest}`;
    else {
      lines.push(current);
      current = rest;
    }
  }
  if (current || lines.length === 0) lines.push(current);
  return lines;
}

function pageContent(lines: readonly string[]): string {
  const top = PAGE_HEIGHT - MARGIN;
  const body = lines.map((line) => `(${pdfString(line)}) Tj T*`).join("\n");
  return `BT\n/F1 ${FONT_SIZE} Tf\n${LEADING} TL\n${MARGIN} ${top} Td\n${body}\nET`;
}

function toBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
  return bytes;
}

/**
 * A PDF of `paragraphs`, one after another, wrapped and paginated. Every byte is ASCII,
 * so string offsets are byte offsets in the cross-reference table.
 */
export function buildTextPdf(title: string, paragraphs: readonly string[]): Uint8Array {
  const lines = paragraphs.flatMap((paragraph) => wrapText(paragraph));
  const pages: string[][] = [];
  for (let i = 0; i < lines.length; i += LINES_PER_PAGE)
    pages.push(lines.slice(i, i + LINES_PER_PAGE));
  if (pages.length === 0) pages.push([""]);

  // 1 catalog, 2 page tree, 3 font, 4 info, then a page and its content per page.
  const objects: string[] = [];
  const pageRefs = pages.map((_, i) => `${5 + i * 2} 0 R`);
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push(`<< /Type /Pages /Kids [${pageRefs.join(" ")}] /Count ${pages.length} >>`);
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  objects.push(`<< /Title (${pdfString(title)}) /Producer (Hospital Bill Check skeleton) >>`);
  pages.forEach((pageLines, i) => {
    const content = pageContent(pageLines);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${6 + i * 2} 0 R >>`,
    );
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefAt = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return toBytes(out);
}

/** The stub report's content as the screen receives it from `GET /api/report`. */
export interface ReportView {
  readonly reportId: string;
  readonly revision: number;
  readonly kind: string;
  readonly checks: readonly { readonly checkId: string; readonly outcome: string }[];
  readonly findingCount: number;
  readonly ruleLibraryVersion: string;
  readonly referenceDataVersions: Readonly<Record<string, string>>;
  readonly generatedAt: string;
}

/** The report's paragraphs, with the test-report label and every version (BR10.4, NFR5.1). */
export function reportParagraphs(report: ReportView): string[] {
  const references = Object.entries(report.referenceDataVersions)
    .map(([name, version]) => `${name} ${version}`)
    .join(", ");
  return [
    `${t("app.title")} - ${t("report.stub-label")}`,
    t("report.stub-summary"),
    "",
    `${t("report.checks-heading")}:`,
    ...report.checks.map((check) => `- ${check.checkId}: ${t("report.check-not-run")}`),
    "",
    `${t("report.finding-count")}: ${report.findingCount}`,
    `${t("report.rule-version")}: ${report.ruleLibraryVersion}`,
    `${t("report.reference-versions")}: ${references}`,
    `${t("report.generated-at")}: ${report.generatedAt}`,
  ];
}

/** The stub report as a PDF, built on this device. */
export function buildReportPdf(report: ReportView): Uint8Array {
  return buildTextPdf(`${t("app.title")} - ${t("report.stub-label")}`, reportParagraphs(report));
}
