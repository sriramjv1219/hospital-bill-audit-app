import type { AnswerCode } from "./errors.ts";
import type { Engines } from "./engines.types.ts";
import type { PageRequest } from "./channel.ts";
import { layoutPage, type LayoutResult, type Token } from "./layout.ts";
import { legibilityOf } from "./ocr.ts";
import { imageSize, pageKind } from "./pageKind.ts";
import { hasTextLayer } from "./pdfText.ts";
import type { TempArea } from "./tempDir.ts";

/** OCR renders an image-only PDF page at 150 dots per inch (PDF points are 1/72 inch). */
export const RENDER_SCALE = 150 / 72;
/** An OCR row whose mean word confidence is under this is reported unread, not guessed. */
export const UNREAD_BELOW = 0.3;

/** The reader names and versions an answer records (BR1.1), from the lock file. */
export interface ReaderVersions {
  readonly pdf: { readonly name: string; readonly version: string };
  readonly ocr: { readonly name: string; readonly version: string };
}

export type Answer =
  | { readonly ok: true; readonly reading: Record<string, unknown> }
  | { readonly ok: false; readonly code: AnswerCode };

function reading(
  reader: { name: string; version: string },
  pageNumber: number,
  legibility: number,
  layout: LayoutResult,
): Answer {
  return {
    ok: true,
    reading: {
      readerName: reader.name,
      readerVersion: reader.version,
      pageNumber,
      ...(layout.pageOfPage ? { pageOfPage: layout.pageOfPage } : {}),
      legibility,
      headerFields: layout.headerFields,
      lineItems: layout.lineItems,
      totals: layout.totals,
      dischargeSummaryFields: layout.dischargeSummaryFields,
      unreadLines: layout.unreadLines,
      // CN-DI1: the page-1 heading and whether hospital content was found, for document-intake.
      ...(layout.printedTitle ? { printedTitle: layout.printedTitle } : {}),
      contentFound: layout.contentFound,
    },
  };
}

function extentOf(tokens: readonly Token[]) {
  return {
    width: Math.max(1, ...tokens.map((t) => t.x + t.w)),
    height: Math.max(1, ...tokens.map((t) => t.y + t.h)),
  };
}

async function ocrPage(
  image: Uint8Array,
  request: PageRequest,
  engines: Engines,
  versions: ReaderVersions,
): Promise<Answer> {
  const { tokens } = await engines.ocr(image);
  const size = imageSize(image) ?? extentOf(tokens);
  const layout = layoutPage(tokens, {
    ...size,
    pageNumber: request.pageNumber,
    unreadBelow: UNREAD_BELOW,
  });
  return reading(versions.ocr, request.pageNumber, legibilityOf(tokens), layout);
}

/**
 * Reads one page (bill-analysis TS-1, TS-2): a digital PDF from its text layer with pdf.js, an
 * image or an image-only PDF by OCR. A PDF of more than one page is refused with
 * `VALIDATION_FAILED` (NFR Design R-04), as is anything that is not a PDF or an image. The
 * private temporary folder is wiped after every page, whatever happens.
 */
export async function handlePage(
  request: PageRequest,
  engines: Engines,
  versions: ReaderVersions,
  temp: TempArea,
): Promise<Answer> {
  try {
    const kind = pageKind(request.pageImage);
    if (!kind) return { ok: false, code: "VALIDATION_FAILED" };
    if (kind === "image") return await ocrPage(request.pageImage, request, engines, versions);
    let doc;
    try {
      doc = await engines.openPdf(request.pageImage);
    } catch {
      return { ok: false, code: "VALIDATION_FAILED" };
    }
    try {
      if (doc.numPages !== 1) return { ok: false, code: "VALIDATION_FAILED" };
      const text = await doc.textTokens();
      if (hasTextLayer(text.tokens)) {
        const layout = layoutPage(text.tokens, {
          width: text.width,
          height: text.height,
          pageNumber: request.pageNumber,
        });
        return reading(versions.pdf, request.pageNumber, 1, layout);
      }
      const rendered = await doc.renderPng(RENDER_SCALE);
      return await ocrPage(rendered, request, engines, versions);
    } finally {
      await doc.close();
    }
  } catch {
    return { ok: false, code: "INTERNAL" };
  } finally {
    temp.wipe();
  }
}
