// Reads synthetic PDFs built by the family-ui tests back with the installed pdf.js, in a child
// process (pdfText.mjs), so a test sees what a PDF reader sees: the page count and the text items
// with their fonts. Files go to a fresh temporary folder that is removed afterwards.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** How long one read may take: CI runners are slow, and the child loads pdf.js afresh. */
export const PDF_READ_TIMEOUT_MS = 120_000;

/** One text item as pdf.js gives it. */
export interface PdfItem {
  readonly str: string;
  readonly eol: boolean;
  readonly font: string;
}

/** One PDF as read. */
export interface PdfRead {
  readonly pages: number;
  readonly items: readonly (readonly PdfItem[])[];
}

/** Reads each PDF with pdf.js (errors stop the read, so a malformed file fails the test). */
export function readPdfs(files: readonly Uint8Array[]): PdfRead[] {
  const dir = mkdtempSync(path.join(tmpdir(), "hbc-family-pdf-"));
  try {
    const paths = files.map((bytes, i) => {
      const file = path.join(dir, `synthetic-${i}.pdf`);
      writeFileSync(file, bytes);
      return file;
    });
    const out = execFileSync(process.execPath, [path.resolve(__dirname, "pdfText.mjs"), ...paths], {
      encoding: "utf8",
      timeout: PDF_READ_TIMEOUT_MS,
    });
    return JSON.parse(out) as PdfRead[];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The text of one page: the items joined as a reader copies them, a new line at each line end. */
export function pageText(read: PdfRead, page: number): string {
  return (read.items[page] ?? []).map((i) => i.str + (i.eol ? "\n" : "")).join("");
}

/** The text of every page, in order. */
export function allText(read: PdfRead): string {
  return read.items.map((_, i) => pageText(read, i)).join("\n");
}

/** A Blob's bytes. */
export async function bytesOf(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

/** Bytes as a latin1 string, for looking at the PDF's own syntax. */
export function latin1(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("latin1");
}
