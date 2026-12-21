// W6 and W7 step 3: the family's type choice and Keep (code-generation Step 31; BR6.1, BR6.4,
// BR6.5, BR11.2). Both run under the session lock in one transaction, so a correction with scope
// `document` changes every photo of the document or none. The system never changes a type the
// family set (BR6.4). family-ui asks case-processing to rebuild from the bill-model step after
// either one when pages were already read (BR11.2); nothing is read again.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { FileRefInput, SetDocumentTypeInput } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { correctionTargets, familyPatch, isGone } from "@/units/document-intake/model/types";
import type { IntakeDeps } from "@/units/document-intake/uploads/context";

const SESSION_ENDING = () => fail("SESSION_INVALID", "the session's deletion has started");

/** W6 `setDocumentType`: the file, or every photo of its document for scope `document`. */
export async function setDocumentType(
  deps: IntakeDeps,
  input: SetDocumentTypeInput,
): Promise<Result<void>> {
  return deps.store.withSessionLock(input.sessionId, {}, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
    const file = await tx.file(input.fileId);
    if (!file) return fail("NOT_FOUND", "no such file");
    const chosen = correctionTargets(file, input.scope, await tx.files());
    if (!("targets" in chosen)) return chosen;
    const patch = { ...familyPatch(input.documentType), lastWriteAt: deps.clock.now() };
    for (const fileId of chosen.targets) {
      const updated = await tx.updateFile(fileId, patch);
      // Every target was read under this lock; one that vanished means the store is broken.
      if (!updated) throw new Error("a target file vanished under the session lock");
    }
    return ok(undefined);
  });
}

/** W7 step 3 `keepFile`: Keep on the not-a-hospital-document prompt (BR6.5). */
export async function keepFile(deps: IntakeDeps, input: FileRefInput): Promise<Result<void>> {
  return deps.store.withSessionLock(input.sessionId, {}, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
    const file = await tx.file(input.fileId);
    if (!file || isGone(file)) return fail("NOT_FOUND", "no such file");
    if (file.keptByFamily) return ok(undefined);
    const kept = await tx.updateFile(file.fileId, {
      keptByFamily: true,
      lastWriteAt: deps.clock.now(),
    });
    if (!kept) throw new Error("the file vanished under the session lock");
    return ok(undefined);
  });
}
