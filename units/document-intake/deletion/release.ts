// W10 `releaseOriginal`, first form (code-generation Step 43, as the founder decision of
// 2026-12-21 in Step 24 records: case-processing reads through `pagesToProcess`, `pageImage` and
// `releaseOriginal`; BR8.1, BR3.10; reliability-design section 5). case-processing calls it for
// every file after its pages' read step, whether reading succeeded or failed. Every stored byte
// of the file is deleted, the original and the parts, and the absence of the original and of the
// current cut's parts is read back; only then is the file `released` with `originalDeletedAt`. A
// failed delete answers STORE_UNAVAILABLE with the state unchanged, so the call is retried. A
// second call answers the same.
//
// The closed-beta hand-over (BR8.5), the write slot against a chunk under way and the full
// check against the bounded key space come with Group 4 (Step 55). The beta is off in every
// profile until then, so no original is ever kept for one here.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { FileRefInput } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { originalKey, partKey } from "@/units/document-intake/files/keys";
import type { IntakeFile } from "@/units/document-intake/model/records";
import { CUT_WAIT_REASON } from "@/units/document-intake/telemetry/events";
import {
  deleteKeys,
  keysOfFile,
  waitWhileSplitting,
  type IntakeDeps,
} from "@/units/document-intake/uploads/context";

const SESSION_ENDING = () => fail("SESSION_INVALID", "the session's deletion has started");
const DELETED = () => ok({ deleted: true as const });

/** The states in which a file holds no stored bytes: a release answers deleted at once. */
const WITHOUT_BYTES: readonly IntakeFile["uploadState"][] = ["released", "removed", "refused"];

/** True when none of the file's original or current parts can be read back. */
async function nothingLeft(deps: IntakeDeps, file: IntakeFile): Promise<boolean> {
  const keys = [originalKey(file.sessionId, file.fileId)];
  if (file.splitAttempt >= 1) {
    for (let k = 1; k <= (file.pageCount ?? 0); k += 1) {
      keys.push(partKey(file.sessionId, file.fileId, file.splitAttempt, k));
    }
  }
  for (const key of keys) {
    const read = await deps.bytes.getStream(key);
    if (!read.ok || read.value.found) return false;
  }
  return true;
}

/** W10 for one call. */
export async function releaseOriginal(
  deps: IntakeDeps,
  input: FileRefInput,
): Promise<{ result: Result<{ deleted: true }>; waited: boolean }> {
  let waited = false;
  const read = await deps.store.read(input.sessionId, async (r) => {
    const checklist = await r.checklist();
    if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
    return ok(await r.file(input.fileId));
  });
  if (!read.ok) return { result: read, waited };
  let file = read.value;
  if (!file) return { result: fail("NOT_FOUND", "no such file"), waited };
  if (file.uploadState === "splitting") {
    waited = true;
    const after = await waitWhileSplitting(deps, input.sessionId, input.fileId);
    if (!after.ok) return { result: after, waited };
    if (!after.value) return { result: fail("NOT_FOUND", "no such file"), waited };
    file = after.value;
  }
  if (WITHOUT_BYTES.includes(file.uploadState)) return { result: DELETED(), waited };
  if (file.uploadState !== "complete") {
    // Only a file whose pages were handed to reading is released (W10, BR8.1).
    return { result: fail("VALIDATION_FAILED", "the file was not read"), waited };
  }

  // Every key the file may hold, then a read-back of the ones a complete file holds.
  const deleted = await deleteKeys(deps, keysOfFile(file), "release");
  if (!deleted.ok) return { result: deleted, waited };
  if (!(await nothingLeft(deps, file))) {
    return { result: fail("STORE_UNAVAILABLE", "stored bytes remain"), waited };
  }

  const released = await deps.store.withSessionLock(input.sessionId, {}, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
    const updated = await tx.updateFile(
      input.fileId,
      { uploadState: "released", originalDeletedAt: deps.clock.now() },
      { states: ["complete"] },
    );
    if (updated) return ok(undefined);
    const current = await tx.file(input.fileId);
    if (!current) return fail("NOT_FOUND", "no such file");
    // Released by another call meanwhile, or removed: its bytes are gone either way.
    if (WITHOUT_BYTES.includes(current.uploadState)) return ok(undefined);
    return fail("STORE_UNAVAILABLE", CUT_WAIT_REASON);
  });
  if (!released.ok) return { result: released, waited };
  return { result: DELETED(), waited };
}
