// Document placement (BR4.1, BR4.2, BR7.4; code-generation Step 5). A file joins a document only
// once its format is known, on its first chunk: a PDF gets its own document of kind pdf; a photo
// joins the session's photo document for its grouping key, or starts one. A replacement never
// starts a document: it takes the replaced page's document. Pure: no I/O.
import "@/units/document-intake/boundary";
import type { DocumentId } from "@/contracts/types/ids";
import type { FileFormat, IntakeDocument, IntakeFile } from "@/units/document-intake/model/records";

/** Where a file goes: an existing document, or a new one of the given kind. */
export type Placement =
  | { readonly kind: "existing"; readonly documentId: DocumentId }
  | { readonly kind: "new"; readonly documentKind: "pdf" | "photos" };

/**
 * Places a file whose format is now known. `documents` are the session's documents;
 * `replacedPageDocumentId` is the replaced page's document, for a replacement.
 */
export function placeFile(
  file: Pick<IntakeFile, "groupingKey" | "replacesPageId">,
  format: FileFormat,
  documents: readonly Pick<IntakeDocument, "documentId" | "groupingKey" | "kind">[],
  replacedPageDocumentId?: DocumentId,
): Placement {
  if (file.replacesPageId) {
    if (!replacedPageDocumentId)
      throw new Error("a replacement needs the replaced page's document");
    return { kind: "existing", documentId: replacedPageDocumentId };
  }
  if (format === "pdf") return { kind: "new", documentKind: "pdf" };
  const photos = documents.find((d) => d.kind === "photos" && d.groupingKey === file.groupingKey);
  return photos
    ? { kind: "existing", documentId: photos.documentId }
    : { kind: "new", documentKind: "photos" };
}

/**
 * A file's position in its document: 1 for a PDF; for a photo, its rank by announce sequence among
 * the document's photos, so photos whose first chunks arrive out of order keep the order taken
 * (BR4.1). A replacement shows the replaced file's position (BR7.4), which the caller passes.
 * Files not in the document, removed or replacements are left out of the ranking.
 */
export function positionInDocument(
  file: Pick<IntakeFile, "fileId" | "documentId" | "announceSeq" | "replacesPageId">,
  documentFiles: readonly Pick<
    IntakeFile,
    "fileId" | "documentId" | "announceSeq" | "uploadState" | "replacesPageId"
  >[],
  documentKind: "pdf" | "photos",
  replacedFilePosition?: number,
): number | undefined {
  if (!file.documentId) return undefined;
  if (file.replacesPageId) return replacedFilePosition;
  if (documentKind === "pdf") return 1;
  const ranked = documentFiles
    .filter(
      (f) => f.documentId === file.documentId && !f.replacesPageId && f.uploadState !== "removed",
    )
    .map((f) => f.announceSeq)
    .sort((a, b) => a - b);
  const rank = ranked.indexOf(file.announceSeq);
  return rank < 0 ? undefined : rank + 1;
}
