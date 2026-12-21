// W7 `removeFile` (code-generation Step 17; BR3.10, BR8.3; reliability-design section 5; R-18). A
// removal waits at most 5 s for a cut under way, sets the file `removed` (so no later chunk or
// commit can touch it) and then deletes every key it may hold; a retry deletes again, which is
// harmless, and answers success. A delete that keeps failing leaves keys the clean-up job finds by
// its listing and deletes (W16). Session deletion (W15) is in `deletion/session.ts`.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { FileRefInput } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { answerByState } from "@/units/document-intake/model/answers";
import { CUT_WAIT_REASON } from "@/units/document-intake/telemetry/events";
import {
  deleteKeys,
  keysOfFile,
  waitWhileSplitting,
  type IntakeDeps,
  type NameMatches,
} from "@/units/document-intake/uploads/context";

/** W7: removes a file in any state (BR8.3). */
export async function removeFile(
  deps: IntakeDeps,
  names: NameMatches,
  input: FileRefInput,
): Promise<{ result: Result<{ removed: true }>; waited: boolean }> {
  let waited = false;
  const read = await deps.store.read(input.sessionId, async (r) => ok(await r.file(input.fileId)));
  if (!read.ok) return { result: read, waited };
  if (!read.value) return { result: fail("NOT_FOUND", "no such file"), waited };
  if (answerByState("removeFile", read.value).kind === "wait") {
    waited = true;
    const after = await waitWhileSplitting(deps, input.sessionId, input.fileId);
    if (!after.ok) return { result: after, waited };
  }
  const marked = await deps.store.withSessionLock(input.sessionId, {}, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist?.deletionStartedAt !== undefined) {
      return fail("SESSION_INVALID", "the session's deletion has started");
    }
    const file = await tx.file(input.fileId);
    if (!file) return fail("NOT_FOUND", "no such file");
    const answer = answerByState("removeFile", file);
    if (answer.kind === "wait") return fail("STORE_UNAVAILABLE", CUT_WAIT_REASON);
    if (answer.kind === "done") return ok(file);
    const removed = await tx.updateFile(
      file.fileId,
      {
        uploadState: "removed",
        chunkWriteStartedAt: undefined,
        splitStartedAt: undefined,
        lastWriteAt: deps.clock.now(),
      },
      { states: [file.uploadState] },
    );
    return removed ? ok(removed) : fail("STORE_UNAVAILABLE", CUT_WAIT_REASON);
  });
  if (!marked.ok) return { result: marked, waited };
  names.forget(input.sessionId, input.fileId);
  // Deleted again on every call, so a retry after a failed delete finishes the job.
  const deleted = await deleteKeys(deps, keysOfFile(marked.value), "removal");
  if (!deleted.ok) return { result: deleted, waited };
  return { result: ok({ removed: true }), waited };
}
