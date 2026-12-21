// W15 `deleteSessionData`, LC-9 (code-generation Steps 17 and 56; BR5.4, BR8.4, BR8.5; NFR8.3;
// reliability-design section 8; security-design section 12; R-02, R-08, R-18). session-privacy
// calls it at every session end and retries until it answers deleted. The keys go first and the
// records that name them last, so a retry always knows what is left:
//   1. Under the session lock, set the deletion mark: every later chunk, completion, release and
//      record write of the session is refused (SESSION_INVALID while the deletion is under way).
//   2. Cancel this process's beta hand-overs of the session through their abort signal; each
//      raises `alert.beta-handover-failed` as it stops, and session end never waits for one.
//   3. Wait at most 5 s for live writes (a chunk written in the last 30 s, a cut started less than
//      2 minutes ago), re-reading every 250 ms, then go on whether or not they ended.
//   4. Delete every file's whole key space, and every key the area still lists under the session's
//      folder where the credential can list. A failed delete answers STORE_UNAVAILABLE and keeps
//      every record.
//   5. Then every record of the session in one transaction, the checklist row last, with its beta
//      reference codes and rate counts; check that no record and no key remains.
//   6. Answer deleted. An empty or already-deleted session answers deleted.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { sessionPrefix } from "@/units/document-intake/files/keys";
import type { IntakeFile } from "@/units/document-intake/model/records";
import {
  CHUNK_ABANDONED_MS,
  CUT_WAIT_MS,
  CUT_WAIT_STEP_MS,
  deleteKeys,
  keysOfFile,
  type IntakeDeps,
  type NameMatches,
} from "@/units/document-intake/uploads/context";

/** A cut started less than this long ago may still write (security-design section 12, step 3). */
export const LIVE_CUT_MS = 2 * 60_000;

/** True while a write of the session may still land: a recent chunk, or a recent cut (step 3). */
export function writeUnderWay(files: readonly IntakeFile[], now: number): boolean {
  return files.some(
    (f) =>
      (f.uploadState === "splitting" &&
        f.splitStartedAt !== undefined &&
        now - f.splitStartedAt < LIVE_CUT_MS) ||
      (f.chunkWriteStartedAt !== undefined && now - f.chunkWriteStartedAt < CHUNK_ABANDONED_MS),
  );
}

/** Every key the session holds: each file's bounded key space, plus any key the area lists. */
async function keysOfSession(
  deps: IntakeDeps,
  sessionId: SessionId,
  files: readonly IntakeFile[],
): Promise<Result<{ keys: string[]; listed: boolean }>> {
  const keys = new Set(files.flatMap((f) => keysOfFile(f)));
  const listed = await deps.bytes.listObjects(sessionPrefix(sessionId));
  if (listed.ok) for (const object of listed.value) keys.add(object.key);
  return ok({ keys: [...keys], listed: listed.ok });
}

/** W15 (BR8.4): idempotent; an empty session answers deleted. */
export async function deleteSessionData(
  deps: IntakeDeps,
  names: NameMatches,
  sessionId: SessionId,
): Promise<Result<{ deleted: true }>> {
  names.forget(sessionId);
  // 1. The mark.
  const marked = await deps.store.withSessionLock(sessionId, {}, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist && checklist.deletionStartedAt === undefined) {
      await tx.markDeletionStarted(deps.clock.now());
    }
    return ok(undefined);
  });
  if (!marked.ok) return marked;

  // 2. Hand-overs under way in this process stop now; each raises its own alert.
  deps.handovers?.cancel(sessionId);

  // 3. At most 5 s for live writes, then on.
  const until = deps.clock.now() + CUT_WAIT_MS;
  let files: IntakeFile[] = [];
  for (;;) {
    const read = await deps.store.read(sessionId, async (r) => ok(await r.files()));
    if (!read.ok) return read;
    files = read.value;
    if (!writeUnderWay(files, deps.clock.now()) || deps.clock.now() >= until) break;
    await deps.sleep(CUT_WAIT_STEP_MS);
  }

  // 4. Every key first; the records that name them stay until every delete succeeded.
  const space = await keysOfSession(deps, sessionId, files);
  if (!space.ok) return space;
  if (space.value.keys.length > 0) {
    const deleted = await deleteKeys(deps, space.value.keys, "session");
    if (!deleted.ok) return deleted;
  }

  // 5. Then the records, the checklist row last (in one transaction), and a check nothing is left.
  const removed = await deps.store.withSessionLock(sessionId, {}, async (tx) => {
    await tx.deleteSession();
    return ok(undefined);
  });
  if (!removed.ok) return removed;
  deps.rateCounter?.forget(sessionId);
  const left = await deps.store.read(sessionId, async (r) =>
    ok((await r.checklist()) !== undefined || (await r.files()).length > 0),
  );
  if (!left.ok) return left;
  if (left.value) return fail("STORE_UNAVAILABLE", "session records remain");
  if (space.value.listed) {
    const after = await deps.bytes.listObjects(sessionPrefix(sessionId));
    if (!after.ok || after.value.length > 0)
      return fail("STORE_UNAVAILABLE", "session keys remain");
  }
  return ok({ deleted: true });
}
