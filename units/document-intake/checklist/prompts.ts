// W13 steps 3 and 4: the checklist's page prompts (code-generation Steps 46 and 54; BR7.5, BR7.6).
// Worked out from the session's files, pages, documents and bill-model results every time the
// checklist is read, never stored: per document in the order its first file was announced, the
// re-upload prompts (unreadable, read-failed), missing-page, out-of-order, not-a-hospital-document
// and confirm-type, then the bill model's duplicate-page and summary-bill prompts (BR7.6). A
// removed or refused file raises none (BR7.5).
import "@/units/document-intake/boundary";
import type { FileId, PageId } from "@/contracts/types/ids";
import type { PagePrompt } from "@/contracts/types/shapes";
import { countsForChecklist } from "@/units/document-intake/model/checklist";
import { hasDocumentPages, type PageSlot } from "@/units/document-intake/model/documentPages";
import { documentPrompts } from "@/units/document-intake/model/prompts";
import type {
  IntakeChecklist,
  IntakeDocument,
  IntakeFile,
  IntakePage,
} from "@/units/document-intake/model/records";
import { documentsInOrder } from "@/units/document-intake/reading/pages";

/** The bill model's lists as the checklist reads them (W11 step 2; BR7.6). */
export type BillModelLists = Pick<IntakeChecklist, "duplicatePages" | "summaryBillFileIds">;

const NO_LISTS: BillModelLists = { duplicatePages: [], summaryBillFileIds: [] };

/**
 * The bill model's prompts of one document (BR7.6): one duplicate-page prompt per copy page the
 * bill model left out, naming that page and its place, and one summary-bill prompt per file of a
 * bill it marked summary-only. The kept page of a pair raises nothing.
 */
export function billModelPrompts(
  document: Pick<IntakeDocument, "documentId">,
  slots: readonly PageSlot[],
  documentFiles: readonly IntakeFile[],
  lists: BillModelLists,
): PagePrompt[] {
  const prompts: PagePrompt[] = [];
  const copies = new Set<PageId>(lists.duplicatePages.map((p) => p.copyPageId));
  slots.forEach((slot, i) => {
    if (!copies.has(slot.page.pageId) || !countsForChecklist(slot.file)) return;
    prompts.push({
      documentId: document.documentId,
      fileId: slot.file.fileId,
      pageId: slot.page.pageId,
      pageNumber: i + 1,
      prompt: "duplicate-page",
    });
  });
  const summary = new Set<FileId>(lists.summaryBillFileIds);
  for (const file of documentFiles) {
    if (!summary.has(file.fileId) || !countsForChecklist(file)) continue;
    prompts.push({ documentId: document.documentId, fileId: file.fileId, prompt: "summary-bill" });
  }
  return prompts;
}

/** Every page prompt of a session, documents in announce order (BR7.5, BR7.6). */
export function pagePromptsOf(
  documents: readonly IntakeDocument[],
  files: readonly IntakeFile[],
  pages: readonly IntakePage[],
  lists: BillModelLists = NO_LISTS,
): PagePrompt[] {
  return documentsInOrder(documents, files, pages).flatMap(({ document, slots }) => {
    const own = files
      .filter(
        (f) => f.documentId === document.documentId && !f.replacesPageId && hasDocumentPages(f),
      )
      .sort((a, b) => a.announceSeq - b.announceSeq);
    if (own.length === 0) return [];
    return [
      ...documentPrompts(document, slots, own),
      ...billModelPrompts(document, slots, own, lists),
    ];
  });
}
