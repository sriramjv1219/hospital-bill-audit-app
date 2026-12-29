// The device PDF tool (family-ui code generation Step 40; US5.4; NFR8.4, NFR11.6, NFR11.7, NFR13.1;
// BR7.3, BR7.4; Q4 A; performance design section 4). Loaded only with `import()` on the save tap,
// so it is in no route's first load. It builds the report or a letter on the device from what the
// tab already holds, one A4 page per step with a yield to the browser between steps, and answers a
// `Blob` of type `application/pdf`. Nothing is sent anywhere, and no font is fetched: the PDF uses
// the built-in Helvetica fonts and our own ₹ glyph (the founder's PDF fonts decision of 2026-12-29).
// The step function needs no DOM, so it could run unchanged in a worker (plan Q3; not built).
import type { GeneratedLetter, ReportContent } from "@/contracts/types/shapes";
import {
  layoutSteps,
  letterBlocks,
  reportBlocks,
  reportTitle,
  type PdfOptions,
  type PdfSteps,
} from "./steps";
import { letterFileName, pdfBlob, reportFileName } from "./writer";
import { yieldToBrowser } from "./yield";

/**
 * A string only this module's script chunk holds, so the per-merge script check can tell whether
 * the PDF tool is in a route's first load (it must not be) and whether it arrived after the tap
 * (it must). `import()` keeps every export of a module, so the marker stays in the chunk.
 */
export const PDF_CHUNK_MARKER = "hbc-pdf-chunk";

export { letterFileName, reportFileName };
export type { PdfOptions };

/** What a build may be given besides the content: a stop signal, and the yield (tests). */
export interface BuildControl {
  readonly signal?: AbortSignal;
  yieldFn?(): Promise<void>;
}

/** Thrown when a build was stopped (a late result is never used). */
export class PdfBuildStopped extends Error {
  constructor() {
    super("PDF build stopped");
    this.name = "PdfBuildStopped";
  }
}

/** Runs the steps, yielding between pages, and stops at once when the signal is aborted. */
export async function runSteps(steps: PdfSteps, control: BuildControl = {}): Promise<void> {
  const yieldFn = control.yieldFn ?? yieldToBrowser;
  for (;;) {
    if (control.signal?.aborted) throw new PdfBuildStopped();
    const more = steps.step();
    if (!more) return;
    await yieldFn();
  }
}

/** The report as a PDF, built on this device (W20). */
export async function buildReportPdf(
  report: ReportContent,
  options: PdfOptions & BuildControl = {},
): Promise<Blob> {
  const steps = layoutSteps(reportTitle(), reportBlocks(report, options));
  await runSteps(steps, options);
  if (options.signal?.aborted) throw new PdfBuildStopped();
  return pdfBlob(steps.finish());
}

/** One letter as a PDF, with the family's edits in place of the generated body (W21 step 4). */
export async function buildLetterPdf(
  letter: GeneratedLetter,
  edited?: string,
  control: BuildControl = {},
): Promise<Blob> {
  const steps = layoutSteps(letter.title, letterBlocks(letter, edited));
  await runSteps(steps, control);
  if (control.signal?.aborted) throw new PdfBuildStopped();
  return pdfBlob(steps.finish());
}
