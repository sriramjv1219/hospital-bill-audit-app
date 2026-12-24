// W1 and W2: the bill stage and announcing a file (code-generation Step 17; BR1.1, BR1.3, BR1.4,
// BR2.1, BR2.2, BR2.4, BR3.1, BR3.3, BR3.6, BR3.11, BR6.2; reliability-design sections 4 and 7).
// The announce checks run in this order, under the session lock: the stage gate, the size limit,
// resume or ALREADY_UPLOADED by size and SHA-256, the replacement check or the 20-file limit. The
// file name is matched against the title-word table and only the match is kept, in memory.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { FileId, SessionId } from "@/contracts/types/ids";
import type { AnnounceFileInput, SetBillStageInput } from "@/contracts/types/interfaces/units";
import type { BillStage, Checklist } from "@/contracts/types/shapes";
import { newId } from "@/contracts/server/ids/newId";
import { fail, failAlreadyUploaded, ok } from "@/contracts/server/errors/result";
import { pagePromptsOf } from "@/units/document-intake/checklist/prompts";
import { checklistItems } from "@/units/document-intake/model/checklist";
import {
  checkFileLimit,
  checkFileSize,
  INTAKE_CHUNK_SIZE,
} from "@/units/document-intake/model/limits";
import { awaitsReupload } from "@/units/document-intake/model/prompts";
import { newFileRecord } from "@/units/document-intake/model/records";
import { matchFileName } from "@/units/document-intake/model/titleWords";
import type { IntakeDeps, NameMatches } from "@/units/document-intake/uploads/context";

const SESSION_ENDING = () => fail("SESSION_INVALID", "the session's deletion has started");

/** W1: sets the bill stage, creating the session's checklist row when it has none (BR1.4). */
export async function setBillStage(
  deps: IntakeDeps,
  input: SetBillStageInput,
): Promise<Result<void>> {
  return deps.store.withSessionLock(input.sessionId, { create: true }, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
    await tx.setBillStage(input.billStage as BillStage, deps.clock.now());
    return ok(undefined);
  });
}

/**
 * W13: the checklist. The bill stage, read back after a change or a reload (BR1.4, AC2.11.2); the
 * present, missing and optional items of the stage's table (BR10.1 to BR10.3), empty while the
 * stage question is pending; and the page prompts, the bill model's among them (BR7.5, BR7.6).
 */
export async function checklistOf(
  deps: IntakeDeps,
  sessionId: SessionId,
): Promise<Result<Checklist>> {
  return deps.store.read(sessionId, async (reader) => {
    const row = await reader.checklist();
    const files = await reader.files();
    const lists = {
      duplicatePages: row?.duplicatePages ?? [],
      summaryBillFileIds: row?.summaryBillFileIds ?? [],
    };
    const pagePrompts = pagePromptsOf(await reader.documents(), files, await reader.pages(), lists);
    return ok({
      ...(row?.billStage ? { billStage: row.billStage } : {}),
      ...checklistItems(row?.billStage, files, lists.summaryBillFileIds),
      pagePrompts,
    });
  });
}

/** W2: announces a file, or resumes one whose upload did not finish (BR3.3). */
export async function announceFile(
  deps: IntakeDeps,
  names: NameMatches,
  input: AnnounceFileInput,
): Promise<Result<{ fileId: FileId; chunkSize: number }>> {
  const now = deps.clock.now();
  return deps.store.withSessionLock(input.sessionId, {}, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
    if (!checklist?.billStage) {
      return fail("BILL_STAGE_REQUIRED", "the bill stage is not answered yet");
    }
    const tooLarge = checkFileSize(input.sizeBytes);
    if (tooLarge) return tooLarge;
    const files = await tx.files();
    const same = files.find(
      (f) =>
        f.sha256 === input.sha256 &&
        f.sizeBytes === input.sizeBytes &&
        f.uploadState !== "removed" &&
        f.uploadState !== "refused",
    );
    if (same) {
      if (same.uploadState === "announced" || same.uploadState === "receiving") {
        return ok({ fileId: same.fileId, chunkSize: same.chunkSize });
      }
      return failAlreadyUploaded("this file was already uploaded", same.fileId);
    }
    if (input.replacesPageId) {
      const page = (await tx.pages()).find((p) => p.pageId === input.replacesPageId);
      const owner = page ? await tx.file(page.fileId) : undefined;
      // Asked for again, or left with no result when its file was released (NFR8.4).
      if (!page || !owner || !awaitsReupload({ page, file: owner })) {
        return fail("VALIDATION_FAILED", "no re-upload was asked for this page");
      }
    } else {
      const full = checkFileLimit(files);
      if (full) return full;
    }
    const fileId = newId("FileId");
    const file = newFileRecord({
      fileId,
      sessionId: input.sessionId,
      groupingKey: input.groupingKey,
      announceSeq: await tx.takeAnnounceSeq(),
      sizeBytes: input.sizeBytes,
      sha256: input.sha256,
      chunkSize: INTAKE_CHUNK_SIZE,
      ...(input.replacesPageId ? { replacesPageId: input.replacesPageId } : {}),
      now,
    });
    const inserted = await tx.insertFile(file);
    if ("pendingReplacement" in inserted) {
      return failAlreadyUploaded(
        "a re-upload of this page is already pending",
        inserted.pendingReplacement,
      );
    }
    // Only the match is kept, in memory, until completion; the name itself is dropped (BR6.2).
    names.set(input.sessionId, fileId, matchFileName(input.fileName));
    return ok({ fileId, chunkSize: INTAKE_CHUNK_SIZE });
  });
}
