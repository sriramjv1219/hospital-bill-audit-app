// The page prompts of one document (BR4.4, BR6.5, BR6.6, BR7.2, BR7.3, BR7.5, BR7.7;
// code-generation Steps 41 and 46). Pure: no I/O. Prompts are worked out each time the checklist
// is read, never stored. A prompt names its document and, where it is about one file or page,
// that file, that page and the page's place in the document ("Page 4 of the pharmacy bill"); the
// type for that wording is the file's current type, which family-ui has from `listFiles`. No text
// from the file is ever part of a prompt (BR1.2). Duplicate-page and summary-bill prompts come
// from the bill-model lists (Group 4).
import "@/units/document-intake/boundary";
import type { DocumentType, PagePrompt } from "@/contracts/types/shapes";
import { everyPageHasResult, type PageSlot } from "@/units/document-intake/model/documentPages";
import type { IntakeDocument, IntakeFile } from "@/units/document-intake/model/records";
import { needsConfirmType } from "@/units/document-intake/model/types";

/** The most page numbers a missing-page prompt names (the C1 bound). */
export const MAX_MISSING_NUMBERS = 1000;

/** What the family-ui wording of a page prompt needs: the page's place and its document's type. */
export interface PromptWording {
  readonly pageNumber: number;
  readonly documentType: DocumentType;
}

/** True while a page waits for a better copy: asked for again, neither replaced nor skipped (BR7.2, BR7.7). */
export function awaitsReupload(slot: Pick<PageSlot, "page">): boolean {
  return slot.page.reuploadRequested && !slot.page.reuploadSkipped;
}

/**
 * The unreadable and read-failed prompts (BR7.2, BR7.3): one per place whose page was unreadable
 * or failed and is waiting for a better copy. `slots` must be in the order used; the page number
 * is the place in that order.
 */
export function reuploadPrompts(slots: readonly PageSlot[]): PagePrompt[] {
  return slots.flatMap((slot, i): PagePrompt[] => {
    const kind =
      slot.page.readState === "unreadable"
        ? "unreadable"
        : slot.page.readState === "failed"
          ? "read-failed"
          : undefined;
    if (!kind || !awaitsReupload(slot)) return [];
    return [
      {
        documentId: slot.documentId,
        fileId: slot.file.fileId,
        pageId: slot.page.pageId,
        pageNumber: i + 1,
        prompt: kind,
      },
    ];
  });
}

/** The wording inputs of a re-upload prompt: its page's place and its file's type. */
export function wordingOf(slots: readonly PageSlot[], pageId: string): PromptWording | undefined {
  const i = slots.findIndex((s) => s.page.pageId === pageId);
  return i < 0 ? undefined : { pageNumber: i + 1, documentType: slots[i].file.documentType };
}

/**
 * The printed page numbers that never arrived (BR7.2): when the document's pages carry a printed
 * total m and some of 1 to m are not among their printed numbers. None while any page still waits
 * for its result or for a better copy, because the missing number may be that page. The largest
 * total printed on the pages is used.
 */
export function missingPageNumbers(slots: readonly PageSlot[]): number[] {
  if (!everyPageHasResult(slots)) return [];
  if (slots.some(awaitsReupload)) return [];
  const totals = slots.flatMap((s) =>
    s.page.printedTotal !== undefined ? [s.page.printedTotal] : [],
  );
  if (totals.length === 0) return [];
  const total = Math.min(Math.max(...totals), MAX_MISSING_NUMBERS);
  const present = new Set(
    slots.flatMap((s) => (s.page.printedPage !== undefined ? [s.page.printedPage] : [])),
  );
  const missing: number[] = [];
  for (let n = 1; n <= total; n += 1) if (!present.has(n)) missing.push(n);
  return missing;
}

/**
 * Every prompt of one document but the bill-model ones (BR7.5), in a fixed order: re-uploads first,
 * then missing pages, the order used, not-a-hospital-document per file, and one confirm-type.
 * `slots` must be in the order used; `documentFiles` are the document's own files (not
 * replacements) that hold pages.
 */
export function documentPrompts(
  document: Pick<IntakeDocument, "documentId" | "orderChanged">,
  slots: readonly PageSlot[],
  documentFiles: readonly IntakeFile[],
): PagePrompt[] {
  const prompts: PagePrompt[] = reuploadPrompts(slots);
  const complete = everyPageHasResult(slots);
  const missing = missingPageNumbers(slots);
  if (missing.length > 0) {
    prompts.push({
      documentId: document.documentId,
      prompt: "missing-page",
      missingPageNumbers: missing,
    });
  }
  if (complete && document.orderChanged) {
    const orderUsed = slots.flatMap((s) =>
      s.page.printedPage !== undefined ? [s.page.printedPage] : [],
    );
    prompts.push({
      documentId: document.documentId,
      prompt: "out-of-order",
      ...(orderUsed.length > 0 ? { orderUsed } : {}),
    });
  }
  for (const file of documentFiles) {
    if (file.notAHospitalDocument && !file.keptByFamily) {
      prompts.push({
        documentId: document.documentId,
        fileId: file.fileId,
        prompt: "not-a-hospital-document",
      });
    }
  }
  if (complete && needsConfirmType(documentFiles)) {
    prompts.push({ documentId: document.documentId, prompt: "confirm-type" });
  }
  return prompts;
}
