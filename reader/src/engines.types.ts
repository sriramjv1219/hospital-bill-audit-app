import type { Token } from "./layout.ts";

/** A PDF opened by the text-layer engine (pdf.js). */
export interface PdfDocument {
  readonly numPages: number;
  /** Text items of page 1 as tokens in points, y growing down, with the page size. */
  textTokens(): Promise<{ tokens: Token[]; width: number; height: number }>;
  /** Page 1 rendered as a PNG at `scale` (for OCR of an image-only page). */
  renderPng(scale: number): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** The engines the reader runs; real ones in `engines.ts`, fakes in tests. */
export interface Engines {
  openPdf(bytes: Uint8Array): Promise<PdfDocument>;
  /** OCR words of an image as tokens in pixels, with each word's confidence 0 to 1. */
  ocr(image: Uint8Array): Promise<{ tokens: Token[] }>;
  close(): Promise<void>;
}
