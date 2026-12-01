/**
 * Draws a page spec as bytes (text PDF, photo-like PNG or scanned PDF) and builds its
 * recorded reading and answer key. Pure functions of the spec, so the output is the same on
 * every run and every machine.
 */
import { createHash } from "node:crypto";
import {
  printed,
  rowTop,
  TEXT_SIZE_PT,
  type CellSpec,
  type PageSpec,
  type RowSpec,
} from "./layout";
import { PAGE_HEIGHT_PT, PAGE_WIDTH_PT, writePdf, type PdfPage } from "./pdf";
import { encodePng } from "./png";
import { addNoise, BitImage, rotate, textWidth } from "./raster";

/** Image pages are A4 at 150 dots per inch. */
export const IMAGE_WIDTH_PX = 1240;
export const IMAGE_HEIGHT_PX = 1754;
const PX_PER_PT = IMAGE_WIDTH_PX / PAGE_WIDTH_PT;
const TEXT_SCALE = 3;
const TITLE_SCALE = 2;

/** The reader-neutral reading shape (C3 PageReading), as the recordings hold it. */
export interface ReadValueRecord {
  field: string;
  text: string;
  confidence: number;
  position: { page: number; box: { x: number; y: number; w: number; h: number } };
}

export interface PageReadingRecord {
  readerName: string;
  readerVersion: string;
  pageNumber: number;
  pageOfPage?: { current: number; total: number };
  legibility: number;
  headerFields: ReadValueRecord[];
  lineItems: { cells: ReadValueRecord[]; position: ReadValueRecord["position"] }[];
  totals: ReadValueRecord[];
  dischargeSummaryFields: ReadValueRecord[];
  unreadLines: { position: ReadValueRecord["position"]; reason: string }[];
}

/** What a correct reading of the page holds; the accuracy figures are measured against it. */
export interface AnswerKey {
  id: string;
  fileName: string;
  documentType: string;
  format: PageSpec["format"];
  expectedState: "read" | "unreadable";
  header: Record<string, string>;
  dischargeSummary: Record<string, string>;
  lines: Record<string, string>[];
  totals: Record<string, string>;
  unreadAmounts: string[];
  pageOfPage?: { current: number; total: number };
}

/** The legibility minimum the answer keys assume (AnalysisSettings.pageLegibilityMin). */
export const ANSWER_KEY_LEGIBILITY_MIN = 0.4;

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

function cellBox(cell: CellSpec, rowIndex: number) {
  const top = rowTop(rowIndex) - TEXT_SIZE_PT;
  const width = Math.min([...printed(cell)].length * TEXT_SIZE_PT * 0.5, PAGE_WIDTH_PT - cell.x);
  return {
    page: 1,
    box: {
      x: round4(cell.x / PAGE_WIDTH_PT),
      y: round4(top / PAGE_HEIGHT_PT),
      w: round4(width / PAGE_WIDTH_PT),
      h: round4((TEXT_SIZE_PT * 1.25) / PAGE_HEIGHT_PT),
    },
  };
}

function rowBox(row: RowSpec, rowIndex: number) {
  const first = row.cells[0];
  const top = rowTop(rowIndex) - TEXT_SIZE_PT;
  return {
    page: 1,
    box: {
      x: round4(first.x / PAGE_WIDTH_PT),
      y: round4(top / PAGE_HEIGHT_PT),
      w: round4((PAGE_WIDTH_PT - 36 - first.x) / PAGE_WIDTH_PT),
      h: round4((TEXT_SIZE_PT * 1.25) / PAGE_HEIGHT_PT),
    },
  };
}

/** The page as a text PDF: one text object per cell. */
export function textPdfPage(spec: PageSpec): PdfPage {
  return {
    kind: "text",
    items: spec.rows.flatMap((row, index) =>
      row.cells.map((cell) => ({
        x: cell.x,
        y: rowTop(index),
        text: printed(cell),
        size: TEXT_SIZE_PT,
      })),
    ),
  };
}

/** The page drawn as a one-bit image, then turned and noised as its settings say. */
export function pageImage(spec: PageSpec): BitImage {
  let image = new BitImage(IMAGE_WIDTH_PX, IMAGE_HEIGHT_PX);
  spec.rows.forEach((row, index) => {
    const scale = row.kind === "title" ? TITLE_SCALE : TEXT_SCALE;
    const top = Math.round((rowTop(index) - TEXT_SIZE_PT) * PX_PER_PT);
    let rightmost = 0;
    for (const cell of row.cells) {
      const text = printed(cell);
      // A cell never overlaps the one before it: the pixel font is wider than Helvetica.
      const x = Math.max(Math.round(cell.x * PX_PER_PT), rightmost > 0 ? rightmost + 36 : 0);
      image.drawText(x, top, text, scale);
      rightmost = x + textWidth(text, scale);
    }
  });
  const settings = spec.image;
  if (settings) {
    if (settings.skewDegrees !== 0) image = rotate(image, settings.skewDegrees);
    addNoise(image, settings.seed, settings.specks, settings.dropout);
  }
  return image;
}

/** The page's bytes in its format. */
export function renderPage(spec: PageSpec): Uint8Array {
  if (spec.format === "pdf-text") return writePdf([textPdfPage(spec)]);
  const image = pageImage(spec);
  if (spec.format === "scan") return writePdf([{ kind: "image", image }]);
  return encodePng(image);
}

/** Several page specs as one multi-page PDF (text pages). */
export function renderMultiPagePdf(specs: readonly PageSpec[]): Uint8Array {
  return writePdf(specs.map(textPdfPage));
}

function value(cell: CellSpec, rowIndex: number, confidence: number): ReadValueRecord {
  return { field: cell.field, text: cell.text, confidence, position: cellBox(cell, rowIndex) };
}

/** The page's recorded reading: what a correct reader returns for it. */
export function recordingFor(spec: PageSpec): PageReadingRecord {
  const reading: PageReadingRecord = {
    readerName: "recorded-output",
    readerVersion: "1",
    pageNumber: 1,
    legibility: spec.legibility,
    headerFields: [],
    lineItems: [],
    totals: [],
    dischargeSummaryFields: [],
    unreadLines: [],
  };
  if (spec.pageOfPage) reading.pageOfPage = { ...spec.pageOfPage };
  spec.rows.forEach((row, index) => {
    const values = row.cells.map((cell) => value(cell, index, spec.confidence));
    if (row.kind === "header") reading.headerFields.push(...values);
    if (row.kind === "summary") reading.dischargeSummaryFields.push(...values);
    if (row.kind === "line")
      reading.lineItems.push({ cells: values, position: rowBox(row, index) });
    if (row.kind === "total") reading.totals.push(...values.filter((v) => v.field !== "label"));
    if (row.kind === "unread")
      reading.unreadLines.push({ position: rowBox(row, index), reason: "illegible" });
  });
  return reading;
}

function fieldsOf(rows: readonly RowSpec[], kind: RowSpec["kind"]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of rows.filter((r) => r.kind === kind)) {
    for (const cell of row.cells) if (cell.field !== "label") out[cell.field] = cell.text;
  }
  return out;
}

/** The page's answer key. */
export function answerKeyFor(spec: PageSpec): AnswerKey {
  const key: AnswerKey = {
    id: spec.id,
    fileName: spec.fileName,
    documentType: spec.documentType,
    format: spec.format,
    expectedState: spec.legibility < ANSWER_KEY_LEGIBILITY_MIN ? "unreadable" : "read",
    header: fieldsOf(spec.rows, "header"),
    dischargeSummary: fieldsOf(spec.rows, "summary"),
    lines: spec.rows
      .filter((r) => r.kind === "line")
      .map((r) => Object.fromEntries(r.cells.map((c) => [c.field, c.text]))),
    totals: fieldsOf(spec.rows, "total"),
    unreadAmounts: spec.rows
      .filter((r) => r.kind === "unread")
      .map((r) => r.cells.find((c) => c.field === "net")?.text ?? ""),
  };
  if (spec.pageOfPage) key.pageOfPage = { ...spec.pageOfPage };
  return key;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
