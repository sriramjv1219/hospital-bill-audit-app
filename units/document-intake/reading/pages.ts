// W8: handing pages to reading (code-generation Step 43; BR4.5, BR7.4; security-design section 9).
// `pagesToProcess` answers only pages of `complete` files, whose parts are held, by document and
// then in the order used, each with its document and its file's current type; a replacement's page
// stands where the replaced page stood, and the replaced page is not answered. `pageImage` answers
// the part of exactly those pages, and NOT_FOUND for any other, the same as for a page of another
// session. Files still `locked`, `announced`, `receiving` or `splitting` give no pages, so a job
// started while a file is being unlocked reads the others (W8 step 3).
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { PageRefInput, PageSource, PageToProcess } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { MAX_PART_BYTES } from "@/contracts/server/renderer/protocol";
import { partKey } from "@/units/document-intake/files/keys";
import { slotsInOrderUsed, type PageSlot } from "@/units/document-intake/model/documentPages";
import type { IntakeDocument, IntakeFile, IntakePage } from "@/units/document-intake/model/records";
import type { IntakeDeps } from "@/units/document-intake/uploads/context";

const NO_PAGE = () => fail("NOT_FOUND", "no such page");

/**
 * The session's documents in the order their first file was announced, each with its places in
 * the order used.
 */
export function documentsInOrder(
  documents: readonly IntakeDocument[],
  files: readonly IntakeFile[],
  pages: readonly IntakePage[],
): { document: IntakeDocument; slots: PageSlot[] }[] {
  const firstSeq = new Map<string, number>();
  for (const file of files) {
    if (!file.documentId || file.replacesPageId) continue;
    const seen = firstSeq.get(file.documentId);
    if (seen === undefined || file.announceSeq < seen) {
      firstSeq.set(file.documentId, file.announceSeq);
    }
  }
  return [...documents]
    .sort(
      (a, b) =>
        (firstSeq.get(a.documentId) ?? Number.MAX_SAFE_INTEGER) -
          (firstSeq.get(b.documentId) ?? Number.MAX_SAFE_INTEGER) ||
        a.documentId.localeCompare(b.documentId),
    )
    .map((document) => ({ document, slots: slotsInOrderUsed(document, files, pages) }));
}

/** The places whose part is held now: their page's file is `complete` (BR4.5). */
export function heldSlots(slots: readonly PageSlot[]): PageSlot[] {
  return slots.filter((s) => s.file.uploadState === "complete");
}

/**
 * Where a page came from (change note CN-CP3): `pdf` for a page cut from a PDF, `image` for a photo.
 * From the file's own format, set from its first bytes (BR3.5); a file whose format is not yet
 * known (never the case for a `complete` file) falls back to its document's kind.
 */
export function pageSourceOf(
  file: Pick<IntakeFile, "format">,
  document: Pick<IntakeDocument, "kind">,
): PageSource {
  if (file.format !== undefined) return file.format === "pdf" ? "pdf" : "image";
  return document.kind === "pdf" ? "pdf" : "image";
}

/** W8 step 1: `pagesToProcess`. */
export async function pagesToProcess(
  deps: IntakeDeps,
  sessionId: SessionId,
): Promise<Result<PageToProcess[]>> {
  return deps.store.read(sessionId, async (reader) => {
    const checklist = await reader.checklist();
    if (checklist?.deletionStartedAt !== undefined) {
      return fail("SESSION_INVALID", "the session's deletion has started");
    }
    const files = await reader.files();
    const pages = await reader.pages();
    const answer: PageToProcess[] = [];
    for (const { document, slots } of documentsInOrder(await reader.documents(), files, pages)) {
      for (const slot of heldSlots(slots)) {
        answer.push({
          fileId: slot.file.fileId,
          pageId: slot.page.pageId,
          pageNumber: slot.page.pageNumber,
          documentId: document.documentId,
          documentType: slot.file.documentType,
          source: pageSourceOf(slot.file, document),
        });
      }
    }
    return ok(answer);
  });
}

/** W8 step 2: `pageImage`, the part of a page `pagesToProcess` would answer, and nothing else. */
export async function pageImage(
  deps: IntakeDeps,
  input: PageRefInput,
): Promise<Result<Uint8Array>> {
  const found = await deps.store.read(input.sessionId, async (reader) => {
    const checklist = await reader.checklist();
    if (checklist?.deletionStartedAt !== undefined) {
      return fail("SESSION_INVALID", "the session's deletion has started");
    }
    const files = await reader.files();
    const pages = await reader.pages();
    const page = pages.find((p) => p.pageId === input.pageId);
    if (!page) return NO_PAGE();
    const file = files.find((f) => f.fileId === page.fileId);
    if (!file?.documentId || file.uploadState !== "complete") return NO_PAGE();
    const document = (await reader.documents()).find((d) => d.documentId === file.documentId);
    if (!document) return NO_PAGE();
    const standing = slotsInOrderUsed(document, files, pages).some(
      (s) => s.page.pageId === page.pageId,
    );
    if (!standing) return NO_PAGE();
    return ok({ file, page });
  });
  if (!found.ok) return found;
  const { file, page } = found.value;
  const key = partKey(file.sessionId, file.fileId, file.splitAttempt, page.pageNumber);
  const read = await deps.bytes.getBytes(key, MAX_PART_BYTES);
  if (!read.ok) return fail("STORE_UNAVAILABLE", "page part could not be read");
  if (!read.value.found) return NO_PAGE();
  return ok(read.value.value);
}
