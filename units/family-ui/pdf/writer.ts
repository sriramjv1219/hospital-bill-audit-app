// The device PDF's file writer (family-ui code generation Step 40; performance design section 4,
// step 5; NFR8.4). Each object is turned into bytes as it is written and kept as a `Uint8Array`,
// so no large string is ever built; the cross-reference table is written once at the end. The file
// is plain ASCII PDF 1.4 with four fonts (the built-in Helvetica and Helvetica Bold, never
// embedded, and our own ₹ font in two weights) and never any script or action: no `/JavaScript`,
// no `/JS`, no `/OpenAction`. Nothing here touches the network.
import { FONT_NAMES, STANDARD_FONTS, pdfTextString, rupeeFontDict, rupeeGlyph } from "./fonts";
import { pdfDict } from "./pdfDict";
import { RUPEE_TO_UNICODE } from "./rupee";

/** A4 in points. */
export const PAGE_WIDTH = 595;
export const PAGE_HEIGHT = 842;

/** The name of the form that draws the page total, written once every page is known. */
export const TOTAL_FORM = "Tot";

/** The fixed objects, written first (pages follow from `FIRST_PAGE_OBJECT`). */
const OBJ = {
  catalog: 1,
  pages: 2,
  regular: 3,
  bold: 4,
  rupeeRegular: 5,
  rupeeRegularGlyph: 6,
  rupeeMap: 7,
  rupeeBold: 8,
  rupeeBoldGlyph: 9,
  total: 10,
  info: 11,
  resources: 12,
} as const;
const FIRST_PAGE_OBJECT = 13;

/** Plain ASCII text as bytes (every byte the writer emits is ASCII). */
export function asciiBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code > 0x7e) throw new RangeError("the PDF writer writes ASCII only");
    bytes[i] = code;
  }
  return bytes;
}

/** Writes one PDF: fonts and resources first, then a page per `addPage`, then `finish`. */
export class PdfWriter {
  private readonly parts: Uint8Array[] = [];
  private readonly offsets = new Map<number, number>();
  private readonly pageIds: number[] = [];
  private length = 0;
  private nextId = FIRST_PAGE_OBJECT;
  private finished = false;

  constructor() {
    this.raw("%PDF-1.4\n");
    this.object(OBJ.catalog, `<< /Type /Catalog /Pages ${OBJ.pages} 0 R >>`);
    this.object(OBJ.regular, STANDARD_FONTS.regular);
    this.object(OBJ.bold, STANDARD_FONTS.bold);
    this.object(OBJ.rupeeRegular, rupeeFontDict(OBJ.rupeeRegularGlyph, OBJ.rupeeMap));
    this.stream(OBJ.rupeeRegularGlyph, "", rupeeGlyph("regular"));
    this.stream(OBJ.rupeeMap, "", RUPEE_TO_UNICODE);
    this.object(OBJ.rupeeBold, rupeeFontDict(OBJ.rupeeBoldGlyph, OBJ.rupeeMap));
    this.stream(OBJ.rupeeBoldGlyph, "", rupeeGlyph("bold"));
    this.object(
      OBJ.resources,
      pdfDict(
        [
          `/Font ${pdfDict(
            [
              `/${FONT_NAMES.regular} ${OBJ.regular} 0 R /${FONT_NAMES.bold} ${OBJ.bold} 0 R`,
              `/${FONT_NAMES.rupeeRegular} ${OBJ.rupeeRegular} 0 R`,
              `/${FONT_NAMES.rupeeBold} ${OBJ.rupeeBold} 0 R`,
            ].join(" "),
          )}`,
          `/XObject ${pdfDict(`/${TOTAL_FORM} ${OBJ.total} 0 R`)}`,
        ].join(" "),
      ),
    );
  }

  /** The number of pages written so far. */
  get pageCount(): number {
    return this.pageIds.length;
  }

  private raw(text: string): void {
    const bytes = asciiBytes(text);
    this.parts.push(bytes);
    this.length += bytes.length;
  }

  private object(id: number, body: string): void {
    if (this.offsets.has(id)) throw new Error(`object ${id} written twice`);
    this.offsets.set(id, this.length);
    this.raw(`${id} 0 obj\n${body}\nendobj\n`);
  }

  private stream(id: number, dict: string, content: string): void {
    const data = asciiBytes(content);
    const extra = dict ? ` ${dict}` : "";
    this.offsets.set(id, this.length);
    this.raw(`${id} 0 obj\n<< /Length ${data.length}${extra} >>\nstream\n`);
    this.parts.push(data);
    this.length += data.length;
    this.raw("\nendstream\nendobj\n");
  }

  /** Writes one A4 page from its content stream. */
  addPage(content: string): void {
    if (this.finished) throw new Error("the PDF is already finished");
    const contentId = this.nextId;
    const pageId = this.nextId + 1;
    this.nextId += 2;
    this.stream(contentId, "", content);
    this.object(
      pageId,
      `<< /Type /Page /Parent ${OBJ.pages} 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources ${OBJ.resources} 0 R /Contents ${contentId} 0 R >>`,
    );
    this.pageIds.push(pageId);
  }

  /**
   * Writes the page tree, the page total (`totalContent` is drawn by every page's footer), the
   * document information and the cross-reference table, and answers the file's parts.
   */
  finish(title: string, totalContent: (pages: number) => string): Uint8Array[] {
    if (this.finished) throw new Error("the PDF is already finished");
    if (this.pageIds.length === 0) throw new Error("a PDF needs a page");
    this.finished = true;
    const kids = this.pageIds.map((id) => `${id} 0 R`).join(" ");
    this.object(OBJ.pages, `<< /Type /Pages /Kids [${kids}] /Count ${this.pageIds.length} >>`);
    this.stream(
      OBJ.total,
      `/Type /XObject /Subtype /Form /BBox [0 0 200 40] /Resources ${OBJ.resources} 0 R`,
      totalContent(this.pageIds.length),
    );
    this.object(
      OBJ.info,
      `<< /Title ${pdfTextString(title)} /Producer (Hospital Bill Check, made on this device) >>`,
    );
    const size = this.nextId;
    const xrefAt = this.length;
    let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
    for (let id = 1; id < size; id += 1) {
      const offset = this.offsets.get(id);
      if (offset === undefined) throw new Error(`object ${id} was never written`);
      xref += `${String(offset).padStart(10, "0")} 00000 n \n`;
    }
    this.raw(xref);
    this.raw(
      `trailer\n<< /Size ${size} /Root ${OBJ.catalog} 0 R /Info ${OBJ.info} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`,
    );
    return [...this.parts];
  }
}

/** The parts as one array (tests, and builders that need the bytes). */
export function joinParts(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** The parts as a `Blob` of type `application/pdf`, with no large string concatenation. */
export function pdfBlob(parts: readonly Uint8Array[]): Blob {
  return new Blob(parts as unknown as BlobPart[], { type: "application/pdf" });
}

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

/** The IST calendar date of an instant as `YYYY-MM-DD` (AC5.4.10). */
export function istIsoDate(now: Date): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** The report's file name, `bill-check-YYYY-MM-DD.pdf` (IST date): no name or identifier. */
export function reportFileName(now: Date = new Date()): string {
  return `bill-check-${istIsoDate(now)}.pdf`;
}

/** A letter's file name, `letter-YYYY-MM-DD.pdf` (IST date; W21 step 4). */
export function letterFileName(now: Date = new Date()): string {
  return `letter-${istIsoDate(now)}.pdf`;
}
