// W13 steps 3 and 4: the checklist's page prompts, first form (code-generation Step 46; BR7.5).
// Worked out from the session's files, pages and documents every time the checklist is read, never
// stored: per document in the order its first file was announced, the re-upload prompts
// (unreadable, read-failed), missing-page, out-of-order, not-a-hospital-document and confirm-type.
// Duplicate-page and summary-bill prompts come from the bill-model lists in Group 4.
import "@/units/document-intake/boundary";
import type { PagePrompt } from "@/contracts/types/shapes";
import { hasDocumentPages } from "@/units/document-intake/model/documentPages";
import { documentPrompts } from "@/units/document-intake/model/prompts";
import type { IntakeDocument, IntakeFile, IntakePage } from "@/units/document-intake/model/records";
import { documentsInOrder } from "@/units/document-intake/reading/pages";

/** Every page prompt of a session, documents in announce order (BR7.5). */
export function pagePromptsOf(
  documents: readonly IntakeDocument[],
  files: readonly IntakeFile[],
  pages: readonly IntakePage[],
): PagePrompt[] {
  return documentsInOrder(documents, files, pages).flatMap(({ document, slots }) => {
    const own = files
      .filter(
        (f) => f.documentId === document.documentId && !f.replacesPageId && hasDocumentPages(f),
      )
      .sort((a, b) => a.announceSeq - b.announceSeq);
    return own.length === 0 ? [] : documentPrompts(document, slots, own);
  });
}
