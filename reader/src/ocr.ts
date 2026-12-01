import type { Token } from "./layout.ts";

/** One OCR word: its text, bounding box in pixels and confidence 0 to 100. */
export interface OcrWord {
  readonly text: string;
  readonly confidence: number;
  readonly bbox: {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
  };
}

/** Collects every word of a tesseract.js result (blocks, paragraphs, lines, words). */
export function wordsOf(data: unknown): OcrWord[] {
  const words: OcrWord[] = [];
  const blocks = (data as { blocks?: unknown[] } | null)?.blocks ?? [];
  for (const block of blocks as { paragraphs?: { lines?: { words?: OcrWord[] }[] }[] }[]) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        for (const word of line.words ?? []) words.push(word);
      }
    }
  }
  return words;
}

/** OCR words as layout tokens, confidence scaled to 0 to 1. */
export function tokensFromWords(words: readonly OcrWord[]): Token[] {
  return words
    .filter((w) => typeof w.text === "string" && w.text.trim().length > 0)
    .map((w) => ({
      text: w.text,
      x: w.bbox.x0,
      y: w.bbox.y0,
      w: Math.max(1, w.bbox.x1 - w.bbox.x0),
      h: Math.max(1, w.bbox.y1 - w.bbox.y0),
      confidence: Math.min(1, Math.max(0, w.confidence / 100)),
    }));
}

/** A page's legibility: the mean word confidence, 0 when nothing was read. */
export function legibilityOf(tokens: readonly Token[]): number {
  if (tokens.length === 0) return 0;
  const mean = tokens.reduce((sum, t) => sum + t.confidence, 0) / tokens.length;
  return Math.round(mean * 10_000) / 10_000;
}
