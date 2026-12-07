import "server-only";
import type { AccuracyPageReading, BillAnalysisAccuracy } from "@/contracts/types/interfaces/units";
import type { LineCells } from "@/scripts/lib/reader-accuracy";
import type { BillPage } from "../testset/billFiles";

/*
 * Reads every page of one admitted bill (accuracy-runner plan Step 9). The pages are read in
 * parallel through bill-analysis's page-reading accuracy operation and put back into page order.
 * One page that cannot be read after its retries fails the whole reading (`reader-failed`); the
 * bill still feeds the check figures (security-design.md section 4.2a).
 */

/** The document type every synthetic test bill page is read as. */
export const DOCUMENT_TYPE = "final-bill";

/** A bill's read lines page by page, or why it could not be read (section 4.1). */
export type BillReading =
  | {
      readonly ok: true;
      /** The read lines of each page, in page order. */
      readonly pages: readonly (readonly LineCells[])[];
      /** The reader name and version of each page's answer. */
      readonly readers: readonly { readerName: string; readerVersion: string }[];
    }
  | { readonly ok: false; readonly reason: "reader-failed" };

/** Reads the pages of a bill, in parallel, and returns their lines in page order. */
export async function readBill(
  unit: Pick<BillAnalysisAccuracy, "readAccuracyPage">,
  pages: readonly BillPage[],
): Promise<BillReading> {
  const results = await Promise.all(
    pages.map((page) =>
      unit.readAccuracyPage({
        pageImage: page.bytes,
        pageNumber: page.pageNumber,
        documentType: DOCUMENT_TYPE,
      }),
    ),
  );
  const readings: AccuracyPageReading[] = [];
  for (const result of results) {
    if (!result.ok) return { ok: false, reason: "reader-failed" };
    readings.push(result.value);
  }
  const ordered = pages
    .map((page, i) => ({ number: page.pageNumber, reading: readings[i] }))
    .sort((a, b) => a.number - b.number);
  return {
    ok: true,
    pages: ordered.map((p) => p.reading.lines.map((l) => l.cells)),
    readers: ordered.map((p) => ({
      readerName: p.reading.readerName,
      readerVersion: p.reading.readerVersion,
    })),
  };
}
