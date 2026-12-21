// The pages of a document, in order (BR4.3 to BR4.5, BR7.4; code-generation Step 41). Pure: no
// I/O. A document's pages are its files' pages, files in position order (announce order) and
// pages in their own order: the order given. A page replaced by a re-upload is stood in for by
// the replacement's page, in the same place, so the document keeps its length (BR7.4); a
// replacement that is itself replaced is followed in turn. Once every page has a result the order
// used may differ from the order given (BR4.3); `pageOrder` keeps it as the pages that stood in
// each place then.
import "@/units/document-intake/boundary";
import type { DocumentId, FileId, PageId } from "@/contracts/types/ids";
import type { IntakeDocument, IntakeFile, IntakePage } from "@/units/document-intake/model/records";

/** One place in a document: the page that stands there now and the file that holds it. */
export interface PageSlot {
  readonly documentId: DocumentId;
  /** 1-based place in the order given (the replaced file's place for a replacement, BR7.4). */
  readonly givenPosition: number;
  /** The page standing in this place now: the latest applied replacement, else the original. */
  readonly page: IntakePage;
  readonly file: IntakeFile;
  /** Every page that has stood in this place, the original first. */
  readonly chain: readonly PageId[];
}

/** The states in which a file's pages belong to its document (functional-spec section 6). */
const WITH_PAGES: readonly IntakeFile["uploadState"][] = ["complete", "released"];

/** True when a file's pages belong to its document: it was cut and is not removed or refused. */
export function hasDocumentPages(file: Pick<IntakeFile, "uploadState">): boolean {
  return WITH_PAGES.includes(file.uploadState);
}

/**
 * The page standing in for `page` now: its applied replacement's page, followed while that is
 * replaced too. A replacement that is not (or no longer) complete or released does not stand in.
 */
function standIn(
  page: IntakePage,
  filesById: ReadonlyMap<FileId, IntakeFile>,
  pagesByFile: ReadonlyMap<FileId, readonly IntakePage[]>,
): { page: IntakePage; file: IntakeFile; chain: PageId[] } | undefined {
  const owner = filesById.get(page.fileId);
  if (!owner) return undefined;
  let current = { page, file: owner, chain: [page.pageId] };
  // A chain can be at most as long as the session has files; the bound stops a malformed loop.
  for (let hop = 0; hop <= filesById.size && current.page.replacedByFileId; hop += 1) {
    const replacement = filesById.get(current.page.replacedByFileId);
    if (!replacement || !hasDocumentPages(replacement) || !replacement.replacementApplied) break;
    const next = pagesByFile.get(replacement.fileId)?.[0];
    if (!next || current.chain.includes(next.pageId)) break;
    current = { page: next, file: replacement, chain: [...current.chain, next.pageId] };
  }
  return current;
}

/**
 * The places of one document in the order given (BR4.1, BR4.5, BR7.4): its own files (not
 * replacements) that hold pages, by announce order, each file's pages by page number, with every
 * replaced page stood in for by its replacement.
 */
export function slotsInGivenOrder(
  document: Pick<IntakeDocument, "documentId">,
  files: readonly IntakeFile[],
  pages: readonly IntakePage[],
): PageSlot[] {
  const filesById = new Map(files.map((f) => [f.fileId, f]));
  const pagesByFile = new Map<FileId, IntakePage[]>();
  for (const page of pages) {
    const list = pagesByFile.get(page.fileId) ?? [];
    list.push(page);
    pagesByFile.set(page.fileId, list);
  }
  for (const list of pagesByFile.values()) list.sort((a, b) => a.pageNumber - b.pageNumber);
  const own = files
    .filter((f) => f.documentId === document.documentId && !f.replacesPageId && hasDocumentPages(f))
    .sort((a, b) => a.announceSeq - b.announceSeq);
  const slots: PageSlot[] = [];
  for (const file of own) {
    for (const page of pagesByFile.get(file.fileId) ?? []) {
      const current = standIn(page, filesById, pagesByFile);
      if (!current) continue;
      slots.push({
        documentId: document.documentId,
        givenPosition: slots.length + 1,
        page: current.page,
        file: current.file,
        chain: current.chain,
      });
    }
  }
  return slots;
}

/**
 * The places in the order used (BR4.3, BR4.5): by the document's `pageOrder` when one was worked
 * out, matching each place by any page that has stood in it, else the order given. A place that
 * `pageOrder` does not name (a page added since) keeps its given place after the named ones.
 */
export function slotsInOrderUsed(
  document: Pick<IntakeDocument, "documentId" | "pageOrder">,
  files: readonly IntakeFile[],
  pages: readonly IntakePage[],
): PageSlot[] {
  const given = slotsInGivenOrder(document, files, pages);
  if (!document.pageOrder || document.pageOrder.length === 0) return given;
  const rank = new Map(document.pageOrder.map((pageId, i) => [pageId, i]));
  const rankOf = (slot: PageSlot) => {
    for (const pageId of slot.chain) {
      const r = rank.get(pageId);
      if (r !== undefined) return r;
    }
    return document.pageOrder!.length + slot.givenPosition;
  };
  return [...given].sort((a, b) => rankOf(a) - rankOf(b) || a.givenPosition - b.givenPosition);
}

/**
 * True when every place of the document has a reading result (BR6.3, BR4.3 trigger): no page
 * standing in it is still `waiting`. A document with no places has none to wait for, and is not
 * complete.
 */
export function everyPageHasResult(slots: readonly PageSlot[]): boolean {
  return slots.length > 0 && slots.every((s) => s.page.readState !== "waiting");
}
