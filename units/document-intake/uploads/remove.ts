// W7 `removeFile` and W15 `deleteSessionData`, first form (code-generation Step 17; BR3.10,
// BR8.3, BR8.4; reliability-design sections 5 and 8; R-18). A removal waits at most 5 s for a cut
// under way, sets the file `removed` (so no later chunk or commit can touch it) and then deletes
// every key it may hold; a retry deletes again, which is harmless, and answers success. Session
// deletion marks the session first, waits at most 5 s for writes under way, deletes every key,
// and only then the records, so a retry always knows what is left. The beta hand-over it cancels
// comes with the beta's own group.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { FileRefInput } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { answerByState } from "@/units/document-intake/model/answers";
import type { IntakeFile } from "@/units/document-intake/model/records";
import { CUT_WAIT_REASON } from "@/units/document-intake/telemetry/events";
import {
  CHUNK_ABANDONED_MS,
  CUT_WAIT_MS,
  CUT_WAIT_STEP_MS,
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

/** True while a write of the session may still land: a cut, or a chunk written in the last 30 s. */
function writeUnderWay(files: readonly IntakeFile[], now: number): boolean {
  return files.some(
    (f) =>
      f.uploadState === "splitting" ||
      (f.chunkWriteStartedAt !== undefined && now - f.chunkWriteStartedAt < CHUNK_ABANDONED_MS),
  );
}

/** W15 `deleteSessionData` (BR8.4): idempotent; an empty session answers deleted. */
export async function deleteSessionData(
  deps: IntakeDeps,
  names: NameMatches,
  sessionId: SessionId,
): Promise<Result<{ deleted: true }>> {
  names.forget(sessionId);
  // 1. The mark: every later chunk, completion and commit of the session is refused.
  const marked = await deps.store.withSessionLock(sessionId, {}, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist && checklist.deletionStartedAt === undefined) {
      await tx.markDeletionStarted(deps.clock.now());
    }
    return ok(checklist !== undefined);
  });
  if (!marked.ok) return marked;

  // 2. Wait at most 5 s for writes under way, then go on (reliability-design section 8).
  const until = deps.clock.now() + CUT_WAIT_MS;
  let files: IntakeFile[] = [];
  for (;;) {
    const read = await deps.store.read(sessionId, async (r) => ok(await r.files()));
    if (!read.ok) return read;
    files = read.value;
    if (!writeUnderWay(files, deps.clock.now()) || deps.clock.now() >= until) break;
    await deps.sleep(CUT_WAIT_STEP_MS);
  }

  // 3. Every key first; the records that name them stay until every delete succeeded.
  const keys = files.flatMap((f) => keysOfFile(f));
  if (keys.length > 0) {
    const deleted = await deleteKeys(deps, keys, "session");
    if (!deleted.ok) return deleted;
  }

  // 4. Then the records, the checklist row last (in one transaction), and a check that none is left.
  const removed = await deps.store.withSessionLock(sessionId, {}, async (tx) => {
    await tx.deleteSession();
    return ok(undefined);
  });
  if (!removed.ok) return removed;
  const left = await deps.store.read(sessionId, async (r) =>
    ok((await r.checklist()) !== undefined || (await r.files()).length > 0),
  );
  if (!left.ok) return left;
  if (left.value) return fail("STORE_UNAVAILABLE", "session records remain");
  return ok({ deleted: true });
}
