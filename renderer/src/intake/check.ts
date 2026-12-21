/*
 * The pdf.js side of the intake checks (document-intake security-design section 7; NFR4.1): each
 * part must open in pdf.js with evaluation, XFA, font faces and system fonts off, and hold exactly
 * one page. Page-1 text is read here too, at most 500 characters, for the type suggestion only
 * (BR6.2). Nothing is drawn and nothing a PDF carries can run.
 */
import { MAX_INTAKE_TEXT_CHARS } from "../../../contracts/server/renderer/protocol.ts";

type PdfjsModule = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
type PdfDocument = Awaited<ReturnType<PdfjsModule["getDocument"]>["promise"]>;

let pdfjs: PdfjsModule | undefined;

async function load(): Promise<PdfjsModule> {
  pdfjs ??= await import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjs;
}

/** Opens a PDF in pdf.js with everything that could run turned off, or answers undefined. */
export async function openPdf(
  bytes: Uint8Array,
): Promise<{ readonly doc: PdfDocument; close(): Promise<void> } | undefined> {
  const lib = await load();
  const task = lib.getDocument({
    data: new Uint8Array(bytes),
    enableXfa: false,
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    stopAtErrors: true,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    return { doc, close: () => task.destroy().catch(() => undefined) };
  } catch {
    await task.destroy().catch(() => undefined);
    return undefined;
  }
}

/** Page-1 text, spaces collapsed, cut to 500 characters. */
export async function pageOneText(doc: PdfDocument): Promise<string> {
  if (doc.numPages < 1) return "";
  const page = await doc.getPage(1);
  const content = await page.getTextContent();
  const text = content.items
    .map((item) => ("str" in item ? item.str : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return [...text].slice(0, MAX_INTAKE_TEXT_CHARS).join("");
}

/** True when the part opens in pdf.js and holds exactly one page. */
export async function partOpens(part: Uint8Array): Promise<boolean> {
  const opened = await openPdf(part);
  if (!opened) return false;
  try {
    return opened.doc.numPages === 1;
  } finally {
    await opened.close();
  }
}
