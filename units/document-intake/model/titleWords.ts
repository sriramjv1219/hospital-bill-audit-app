// The title-word table (BR6.7) and the match of a file name against it (BR6.2, the file-name half,
// code-generation Step 17). Pure: no I/O. Case is ignored and the words must appear whole; the
// first row that matches wins, in the table's order. A name or title in another script matches
// nothing. The name and the text are never kept: only the matched type is (BR1.2).
import "@/units/document-intake/boundary";
import type { DocumentType } from "@/contracts/types/shapes";

/** BR6.7, in its fixed order: the words of each row and the type they give. */
export const TITLE_WORDS: readonly {
  readonly words: readonly string[];
  readonly type: DocumentType;
}[] = [
  { words: ["discharge summary"], type: "discharge-summary" },
  {
    words: ["interim bill", "running bill", "provisional bill", "interim invoice"],
    type: "interim-bill",
  },
  {
    words: ["final bill", "discharge bill", "final invoice", "final settlement"],
    type: "final-bill",
  },
  { words: ["summary bill", "bill summary"], type: "summary-bill" },
  { words: ["pharmacy", "chemist", "medical store", "drug bill"], type: "pharmacy-bill" },
  { words: ["implant invoice", "implant bill", "stent invoice"], type: "implant-invoice" },
  { words: ["sticker"], type: "implant-sticker" },
  { words: ["consumable"], type: "consumable-bill" },
  { words: ["cost estimate", "estimate", "quotation"], type: "estimate" },
  { words: ["package"], type: "package-letter" },
  { words: ["receipt", "advance", "deposit"], type: "payment-receipt" },
  {
    words: ["laboratory", "pathology", "radiology", "investigation", "test report"],
    type: "investigation-report",
  },
];

/**
 * The words of a text in lower case, joined by single spaces, with everything that is not an
 * English letter treated as a break ("Final_Bill-2026.pdf" gives "final bill pdf").
 */
export function wordsOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z]+/g, " ")
    .trim();
}

/** The type the table gives a text, or `undefined` when no row matches. */
export function matchTitleWords(text: string): DocumentType | undefined {
  const words = ` ${wordsOf(text)} `;
  if (words.trim().length === 0) return undefined;
  for (const row of TITLE_WORDS) {
    if (row.words.some((phrase) => words.includes(` ${phrase} `))) return row.type;
  }
  return undefined;
}

/** The longest file name looked at; the rest of a longer name is ignored. */
export const MAX_NAME_CHARS = 255;

/** The type a file name suggests, from its name without the extension (BR6.2). */
export function matchFileName(fileName: string): DocumentType | undefined {
  const name = fileName.slice(0, MAX_NAME_CHARS);
  const dot = name.lastIndexOf(".");
  return matchTitleWords(dot > 0 ? name.slice(0, dot) : name);
}
