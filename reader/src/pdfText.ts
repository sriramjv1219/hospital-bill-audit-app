import type { Token } from "./layout.ts";

/** One pdf.js text item: its string, transform (x and baseline y from the bottom), width and height. */
export interface PdfTextItem {
  readonly str: string;
  readonly transform: readonly number[];
  readonly width: number;
  readonly height: number;
}

/**
 * pdf.js text items as layout tokens (bill-analysis TS-2): positions turned so y grows down,
 * confidence 1, since a text-layer value is the PDF's own text, not a guess.
 */
export function tokensFromTextItems(items: readonly PdfTextItem[], pageHeight: number): Token[] {
  return items
    .filter((item) => typeof item.str === "string" && item.str.trim().length > 0)
    .map((item) => {
      const x = item.transform[4] ?? 0;
      const baseline = item.transform[5] ?? 0;
      const h = item.height > 0 ? item.height : Math.abs(item.transform[3] ?? 10);
      return { text: item.str, x, y: pageHeight - baseline - h, w: item.width, h, confidence: 1 };
    });
}

/** True when the page has a usable text layer; an image-only (scanned) PDF has none. */
export function hasTextLayer(tokens: readonly Token[]): boolean {
  return tokens.some((token) => /[A-Za-z0-9]/.test(token.text));
}
