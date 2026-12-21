// W11: the bill model's inputs and results (code-generation Step 31; BR7.6, BR10.3, BR11.1,
// BR11.2; CN-DI1, CN-DI2). Before every `buildBillModel`, case-processing asks `billModelInputs`:
// the bill stage and every file with read pages or removed after reading, with its document and
// current type. After the bill-model step it passes back the duplicate page pairs and the files
// of summary-only bills, which replace the earlier lists. No name, title or text is in either.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { FileId, PageId, SessionId } from "@/contracts/types/ids";
import type {
  BillModelDocument,
  BillModelInputs,
  RecordBillModelResultsInput,
} from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import type { IntakeFile, IntakePage } from "@/units/document-intake/model/records";
import type { IntakeDeps } from "@/units/document-intake/uploads/context";

/**
 * The files the bill model is told about (BR11.1): each file in a document with at least one page
 * read, listed as removed when it was removed after reading. Files never read are left out: they
 * have no readings for bill-analysis to use or leave out. In announce order.
 */
export function billModelDocuments(
  files: readonly IntakeFile[],
  pages: readonly Pick<IntakePage, "fileId" | "readState">[],
): BillModelDocument[] {
  const read = new Set(pages.filter((p) => p.readState === "read").map((p) => p.fileId));
  return [...files]
    .sort((a, b) => a.announceSeq - b.announceSeq)
    .flatMap((file) => {
      if (!file.documentId || !read.has(file.fileId)) return [];
      return [
        {
          fileId: file.fileId,
          documentId: file.documentId,
          documentType: file.documentType,
          removed: file.uploadState === "removed",
        },
      ];
    });
}

/** `billModelInputs` (W11 step 1): a session with no records answers no stage and no files. */
export async function billModelInputs(
  deps: IntakeDeps,
  sessionId: SessionId,
): Promise<Result<BillModelInputs>> {
  return deps.store.read(sessionId, async (reader) => {
    const checklist = await reader.checklist();
    if (checklist?.deletionStartedAt !== undefined) {
      return fail("SESSION_INVALID", "the session's deletion has started");
    }
    const documents = billModelDocuments(await reader.files(), await reader.pages());
    return ok({
      ...(checklist?.billStage ? { billStage: checklist.billStage } : {}),
      documents,
    });
  });
}

/**
 * `recordBillModelResults` (W11 step 2): the lists replace the earlier ones. Only pages and files
 * of this session are kept; an ID it does not hold is left out, so another session's IDs can
 * never be stored here (security-design section 9).
 */
export async function recordBillModelResults(
  deps: IntakeDeps,
  input: RecordBillModelResultsInput,
): Promise<Result<void>> {
  return deps.store.withSessionLock(input.sessionId, { create: true }, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist?.deletionStartedAt !== undefined) {
      return fail("SESSION_INVALID", "the session's deletion has started");
    }
    const pageIds = new Set<PageId>((await tx.pages()).map((p) => p.pageId));
    const fileIds = new Set<FileId>((await tx.files()).map((f) => f.fileId));
    const seenCopies = new Set<PageId>();
    const duplicatePages = input.duplicatePages.filter((pair) => {
      if (!pageIds.has(pair.copyPageId) || !pageIds.has(pair.keptPageId)) return false;
      if (pair.copyPageId === pair.keptPageId || seenCopies.has(pair.copyPageId)) return false;
      seenCopies.add(pair.copyPageId);
      return true;
    });
    const summaryBillFileIds = [...new Set(input.summaryBillFileIds)].filter((id) =>
      fileIds.has(id),
    );
    await tx.setBillModelResults({ duplicatePages, summaryBillFileIds }, deps.clock.now());
    return ok(undefined);
  });
}
