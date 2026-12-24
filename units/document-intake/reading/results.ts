// W9 `recordReadResults` and W12 step 4 `skipReupload` (code-generation Step 43; BR4.3, BR4.4,
// BR6.3, BR6.5, BR6.6, BR7.1 to BR7.4, BR7.7; CN-DI2). Everything for one result happens in one
// transaction under the session lock: the page's result, and, when it was the last page of its
// document to get one, the document's rules in order: the types refined from printed titles,
// not-a-hospital-document per file, then the page order. The confirm-type prompt (BR6.6) and every
// other prompt are worked out from what is stored when the checklist is read (BR7.5).
//
// A printed title is matched against the title-word table as its result arrives and dropped; only
// the match is kept, until the document's refinement uses it (BR1.2, BR6.3).
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { FileId } from "@/contracts/types/ids";
import type { RecordReadResultsInput, SkipReuploadInput } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  everyPageHasResult,
  hasDocumentPages,
  slotsInGivenOrder,
  type PageSlot,
} from "@/units/document-intake/model/documentPages";
import { pageOrder } from "@/units/document-intake/model/order";
import { releasedWithoutResult } from "@/units/document-intake/model/prompts";
import type { IntakeDocument, IntakeFile, IntakePage } from "@/units/document-intake/model/records";
import { matchTitleWords } from "@/units/document-intake/model/titleWords";
import {
  familyTyped,
  looksNotHospital,
  refineFromMatches,
} from "@/units/document-intake/model/types";
import type { IntakeTx, PagePatch } from "@/units/document-intake/store/store";
import type { IntakeDeps } from "@/units/document-intake/uploads/context";

const SESSION_ENDING = () => fail("SESSION_INVALID", "the session's deletion has started");
const NO_PAGE = () => fail("NOT_FOUND", "no such page");

/** The states in which a page's file is gone for the family: its pages answer NOT_FOUND. */
const GONE: readonly IntakeFile["uploadState"][] = ["removed", "refused"];

/**
 * The page fields one result sets (BR7.1, BR7.2, BR7.3). Every reading field the result does not
 * carry is cleared, so a second result replaces the first whole. An unreadable or failed page is
 * asked for again unless the family already went on without it (BR7.7); a read page is not.
 */
export function resultPatch(
  page: Pick<IntakePage, "pageNumber" | "reuploadSkipped">,
  input: RecordReadResultsInput,
): PagePatch {
  const reading = input.readState !== "failed";
  // Only page 1 of a file carries the title the type is refined from (BR6.3); the text goes here.
  const titleType =
    reading && page.pageNumber === 1 && input.printedTitle
      ? matchTitleWords(input.printedTitle)
      : undefined;
  return {
    readState: input.readState,
    legibility: reading ? input.legibility : undefined,
    printedPage: reading ? input.pageOfPage?.current : undefined,
    printedTotal: reading ? input.pageOfPage?.total : undefined,
    contentFound: reading ? input.contentFound : undefined,
    titleType,
    reuploadRequested: input.readState !== "read" && !page.reuploadSkipped,
  };
}

/** The document's own files (not replacements) that hold pages, in position order. */
function ownFiles(document: IntakeDocument, files: readonly IntakeFile[]): IntakeFile[] {
  return files
    .filter((f) => f.documentId === document.documentId && !f.replacesPageId && hasDocumentPages(f))
    .sort((a, b) => a.announceSeq - b.announceSeq);
}

/**
 * BR6.3: each own file's page-1 title match (from the page standing in its first place now) refines
 * its type unless the family set it; in a photo document untitled photos take the nearest titled
 * one's type. A replacement then takes the type of the file whose page it replaced, so a page is
 * always read and joined with its own document's type (BR7.4, BR11.1).
 */
async function refineTypes(
  tx: IntakeTx,
  document: IntakeDocument,
  slots: readonly PageSlot[],
  files: readonly IntakeFile[],
  pages: readonly IntakePage[],
): Promise<void> {
  const own = ownFiles(document, files);
  const firstPage = new Map<FileId, PageSlot>();
  for (const slot of slots) {
    const original = pages.find((p) => p.pageId === slot.chain[0]);
    if (original?.pageNumber === 1) firstPage.set(original.fileId, slot);
  }
  const changes = refineFromMatches(
    document.kind,
    own.map((f) => {
      const titleType = firstPage.get(f.fileId)?.page.titleType;
      return {
        fileId: f.fileId,
        typeSource: f.typeSource,
        typeCorrectedByUser: f.typeCorrectedByUser,
        ...(titleType ? { titleType } : {}),
      };
    }),
  );
  const typeOf = new Map(own.map((f) => [f.fileId, f]));
  for (const [fileId, choice] of changes) {
    const file = typeOf.get(fileId);
    if (
      !file ||
      (file.documentType === choice.documentType && file.typeSource === choice.typeSource)
    )
      continue;
    const updated = await tx.updateFile(fileId, choice);
    if (updated) typeOf.set(fileId, updated);
  }
  for (const slot of slots) {
    if (!slot.file.replacesPageId) continue;
    const original = pages.find((p) => p.pageId === slot.chain[0]);
    const owner = original ? typeOf.get(original.fileId) : undefined;
    if (!owner || familyTyped(slot.file)) continue;
    if (slot.file.documentType === owner.documentType) continue;
    await tx.updateFile(slot.file.fileId, {
      documentType: owner.documentType,
      typeSource: owner.typeSource === "family" ? "printed-title" : owner.typeSource,
    });
  }
}

/**
 * BR6.5: flags each own file whose places (with any replacement standing in) were all read and
 * showed nothing of a hospital document, unless the family set its type or kept it. The flag is
 * for that file only, never its document's other photos.
 */
async function flagNotHospital(
  tx: IntakeTx,
  document: IntakeDocument,
  slots: readonly PageSlot[],
  pages: readonly IntakePage[],
): Promise<void> {
  const ownerOf = new Map(pages.map((p) => [p.pageId, p.fileId]));
  for (const file of ownFiles(document, await tx.files())) {
    if (file.notAHospitalDocument || file.keptByFamily) continue;
    const filePages = slots
      .filter((s) => ownerOf.get(s.chain[0]) === file.fileId)
      .map((s) => s.page);
    if (!looksNotHospital(file, filePages)) continue;
    await tx.updateFile(file.fileId, {
      notAHospitalDocument: true,
      documentType: "not-a-hospital-document",
    });
  }
}

/** BR4.3, BR4.4: the order used, `orderChanged`, and each standing page's place in it. */
async function orderPages(
  tx: IntakeTx,
  document: IntakeDocument,
  slots: readonly PageSlot[],
): Promise<void> {
  const order = pageOrder(slots.map((s) => s.page));
  await tx.updateDocument(document.documentId, {
    pageOrder: order.order,
    orderChanged: order.changed,
  });
  for (const [i, pageId] of order.order.entries()) {
    const slot = slots.find((s) => s.page.pageId === pageId);
    if (slot && slot.page.detectedOrder !== i + 1) {
      await tx.updatePage(pageId, { detectedOrder: i + 1 });
    }
  }
}

/** W9 step 2, once every page of the document has a result (BR6.3, BR6.5, BR4.3). */
async function documentRules(tx: IntakeTx, document: IntakeDocument): Promise<void> {
  const files = await tx.files();
  const pages = await tx.pages();
  const slots = slotsInGivenOrder(document, files, pages);
  if (!everyPageHasResult(slots)) return;
  await refineTypes(tx, document, slots, files, pages);
  const refreshed = slotsInGivenOrder(document, await tx.files(), pages);
  await flagNotHospital(tx, document, refreshed, pages);
  await orderPages(tx, document, refreshed);
}

/**
 * W9 `recordReadResults`: one page's result. A page not in the session, or of a removed or
 * refused file, is NOT_FOUND; once the page's part is no longer held (the file was released) a
 * result is VALIDATION_FAILED and changes nothing (BR7.1).
 */
export async function recordReadResults(
  deps: IntakeDeps,
  input: RecordReadResultsInput,
): Promise<Result<void>> {
  return deps.store.withSessionLock(input.sessionId, {}, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
    const page = (await tx.pages()).find((p) => p.pageId === input.pageId);
    if (!page) return NO_PAGE();
    const file = await tx.file(page.fileId);
    if (!file || GONE.includes(file.uploadState)) return NO_PAGE();
    if (file.uploadState !== "complete") {
      return fail("VALIDATION_FAILED", "the page's part is no longer held");
    }
    const updated = await tx.updatePage(page.pageId, resultPatch(page, input));
    if (!updated) return NO_PAGE();
    const document = (await tx.documents()).find((d) => d.documentId === file.documentId);
    if (document) await documentRules(tx, document);
    return ok(undefined);
  });
}

/**
 * W12 step 4 `skipReupload` (BR7.7): the family goes on without a better copy. The page is marked
 * skipped and its request cleared, so its prompt goes. A second skip answers success. A page with
 * no request is VALIDATION_FAILED; a page not in the session, or of a removed or refused file,
 * NOT_FOUND.
 */
export async function skipReupload(
  deps: IntakeDeps,
  input: SkipReuploadInput,
): Promise<Result<void>> {
  return deps.store.withSessionLock(input.sessionId, {}, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
    const page = (await tx.pages()).find((p) => p.pageId === input.pageId);
    if (!page) return NO_PAGE();
    const file = await tx.file(page.fileId);
    if (!file || GONE.includes(file.uploadState)) return NO_PAGE();
    if (page.reuploadSkipped && !page.reuploadRequested) return ok(undefined);
    if (!page.reuploadRequested && !releasedWithoutResult(page, file)) {
      return fail("VALIDATION_FAILED", "no re-upload was asked for this page");
    }
    await tx.updatePage(page.pageId, { reuploadSkipped: true, reuploadRequested: false });
    return ok(undefined);
  });
}
