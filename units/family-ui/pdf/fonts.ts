// The device PDF's fonts (family-ui code generation Step 40; the founder's PDF fonts decision of
// 2026-12-29). Text is set in the PDF format's built-in `/Helvetica` and `/Helvetica-Bold` with
// `/WinAnsiEncoding`, which every PDF reader has, so nothing is embedded (no `/FontFile`) and no
// font file is shipped, imported or fetched. Letter widths come from the committed table generated
// from the installed `pdfjs-dist` (`fontMetrics.ts`), so the phone parses no font. The ₹ sign is
// our own one-glyph font (`rupee.ts`): a text run switches to it for that character only. A
// character outside the WinAnsi set and not ₹ is drawn as "?" (accepted in the decision).
import { HELVETICA_BOLD_WIDTHS, HELVETICA_WIDTHS, WIN_ANSI_MOVED } from "./fontMetrics";
import { pdfDict } from "./pdfDict";
import { RUPEE, RUPEE_CODE, RUPEE_WIDTH, rupeeFontDict, rupeeGlyph } from "./rupee";

/** A text face. */
export type Face = "regular" | "bold";

/** The page resource names of the four fonts. */
export const FONT_NAMES = {
  regular: "F1",
  bold: "F2",
  rupeeRegular: "F3",
  rupeeBold: "F4",
} as const;

function standardFont(baseFont: string): string {
  return pdfDict(`/Type /Font /Subtype /Type1 /BaseFont /${baseFont} /Encoding /WinAnsiEncoding`);
}

/** The two standard fonts, never embedded: a name and an encoding, nothing else. */
export const STANDARD_FONTS: Readonly<Record<Face, string>> = {
  regular: standardFont("Helvetica"),
  bold: standardFont("Helvetica-Bold"),
};

export { RUPEE, rupeeFontDict, rupeeGlyph };

/** The WinAnsi code of "?", drawn for a character the fonts do not have. */
export const MISSING_CODE = 0x3f;

const MOVED: ReadonlyMap<number, number> = new Map(WIN_ANSI_MOVED.map(([p, c]) => [p, c]));

/** The WinAnsi code of one character, or undefined when Helvetica cannot draw it. */
export function winAnsiCode(char: string): number | undefined {
  const point = char.codePointAt(0);
  if (point === undefined) return undefined;
  const moved = MOVED.get(point);
  if (moved !== undefined) return moved;
  const latin = (point >= 0x20 && point <= 0x7e) || (point >= 0xa0 && point <= 0xff);
  return latin && HELVETICA_WIDTHS[point]! > 0 ? point : undefined;
}

/** A piece of a line in one font: WinAnsi codes in Helvetica, or ₹ signs in our own font. */
export interface TextRun {
  readonly rupee: boolean;
  readonly codes: readonly number[];
}

/**
 * Text as it is written: NFC-normalised, every run of white space one space, never empty of
 * meaning (control characters become spaces too).
 */
export function cleanText(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
}

/** The text split into runs: ₹ in the ₹ font, everything else in Helvetica, "?" when missing. */
export function toRuns(text: string): TextRun[] {
  const runs: { rupee: boolean; codes: number[] }[] = [];
  for (const char of text) {
    const rupee = char === RUPEE;
    const code = rupee ? RUPEE_CODE : (winAnsiCode(char) ?? MISSING_CODE);
    const last = runs[runs.length - 1];
    if (last && last.rupee === rupee) last.codes.push(code);
    else runs.push({ rupee, codes: [code] });
  }
  return runs;
}

/** The advance of one code in 1/1000 em. */
function advance(code: number, rupee: boolean, face: Face): number {
  if (rupee) return RUPEE_WIDTH;
  return (face === "bold" ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS)[code] ?? 0;
}

/** The width of a text in points at `size`, from the committed width table. */
export function textWidth(text: string, size: number, face: Face): number {
  let units = 0;
  for (const run of toRuns(text)) {
    for (const code of run.codes) units += advance(code, run.rupee, face);
  }
  return (units * size) / 1000;
}

/** Splits one word that is wider than the line into pieces that fit, character by character. */
function splitWord(word: string, width: number, size: number, face: Face): string[] {
  const pieces: string[] = [];
  let current = "";
  for (const char of word) {
    if (current && textWidth(current + char, size, face) > width) {
      pieces.push(current);
      current = char;
    } else current += char;
  }
  if (current) pieces.push(current);
  return pieces;
}

/**
 * Wraps text into lines no wider than `width` points, breaking at spaces and, for a word longer
 * than a whole line, inside the word. An empty text is one empty line.
 */
export function wrapText(text: string, width: number, size: number, face: Face): string[] {
  const words = cleanText(text).split(" ").filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const joined = current ? `${current} ${word}` : word;
    if (textWidth(joined, size, face) <= width) {
      current = joined;
      continue;
    }
    if (current) lines.push(current);
    if (textWidth(word, size, face) <= width) {
      current = word;
      continue;
    }
    const pieces = splitWord(word, width, size, face);
    lines.push(...pieces.slice(0, -1));
    current = pieces[pieces.length - 1] ?? "";
  }
  if (current || lines.length === 0) lines.push(current);
  return lines;
}

/**
 * A PDF literal string of codes: printable ASCII as it is, with `(`, `)` and `\` escaped, and
 * every other byte as an octal escape, so the file stays plain ASCII.
 */
export function pdfLiteral(codes: readonly number[]): string {
  let out = "(";
  for (const code of codes) {
    if (code === 0x28 || code === 0x29 || code === 0x5c) out += `\\${String.fromCharCode(code)}`;
    else if (code >= 0x20 && code <= 0x7e) out += String.fromCharCode(code);
    else out += `\\${code.toString(8).padStart(3, "0")}`;
  }
  return `${out})`;
}

/** A PDF literal string of plain text (for the document information), in WinAnsi. */
export function pdfTextString(text: string): string {
  return pdfLiteral([...cleanText(text)].map((c) => winAnsiCode(c) ?? MISSING_CODE));
}

/**
 * The text-showing operators for one line at the current text position: each run selects its
 * font (`Tf`) and shows its codes (`Tj`). The text is real, selectable text.
 */
export function showText(text: string, size: number, face: Face): string {
  const parts: string[] = [];
  for (const run of toRuns(text)) {
    const font = run.rupee
      ? face === "bold"
        ? FONT_NAMES.rupeeBold
        : FONT_NAMES.rupeeRegular
      : FONT_NAMES[face];
    parts.push(`/${font} ${size} Tf ${pdfLiteral(run.codes)} Tj`);
  }
  return parts.join(" ");
}
