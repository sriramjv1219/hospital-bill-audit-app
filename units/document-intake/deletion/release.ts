// W10 `releaseOriginal` (code-generation Steps 43 and 55; BR8.1, BR8.5, BR3.10; NFR3.8;
// reliability-design sections 5 and 8; security-design section 12). case-processing calls it for
// every file after its pages' read step, whether reading succeeded or failed, and retries on
// STORE_UNAVAILABLE.
//   1. Answer by state, after the late-write guard: a session being deleted answers SESSION_INVALID;
//      a cut under way is waited for (the file's write slot, at most 5 s); a file without bytes
//      answers deleted; a file that was never read answers VALIDATION_FAILED.
//   2. In the closed beta only (BR8.5): hand the original over, once, and keep the answered
//      reference code on the file at once, so a retry after a failed delete never hands it over
//      again. A failed or abandoned hand-over raises its alert and goes on.
//   3. Delete the file's whole bounded key space (chunks, original, every attempt's parts).
//   4. Check that no byte of the file remains: a listing of the file's folder where the credential
//      can list, else a read-back of its known keys. Anything left answers STORE_UNAVAILABLE with
//      the state unchanged.
//   5. Set `released` and `originalDeletedAt`. A second call answers deleted again.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { FileRefInput } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  BETA_OFF,
  handOver,
  HandoversUnderWay,
  type HandoverOutcome,
} from "@/units/document-intake/deletion/beta";
import { chunkKeys, filePrefix, originalKey, partKey } from "@/units/document-intake/files/keys";
import { MAX_PAGES } from "@/units/document-intake/model/limits";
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

/** The keys a read-back checks where the credential cannot list: original, chunks, every part held. */
function readBackKeys(file: IntakeFile): string[] {
  const keys = [
    originalKey(file.sessionId, file.fileId),
    ...chunkKeys(file.sessionId, file.fileId, file.chunkCount),
  ];
  const pages = Math.min(file.pageCount ?? MAX_PAGES, MAX_PAGES);
  for (let a = 1; a <= file.splitAttempt; a += 1) {
    for (let k = 1; k <= pages; k += 1) keys.push(partKey(file.sessionId, file.fileId, a, k));
  }
  return keys;
}

/**
 * True when no byte of the file remains (step 4): nothing under the file's folder where the
 * credential can list, else none of its known keys reads back. A store error is never "nothing".
 */
export async function nothingLeft(deps: IntakeDeps, file: IntakeFile): Promise<boolean> {
  const listed = await deps.bytes.listObjects(filePrefix(file.sessionId, file.fileId));
  if (listed.ok) return listed.value.length === 0;
  for (const key of readBackKeys(file)) {
    const read = await deps.bytes.getStream(key);
    if (!read.ok || read.value.found) return false;
  }
  return true;
}

/** Step 2: the beta hand-over, once per file; its code is written before any byte is deleted. */
async function handOverOnce(deps: IntakeDeps, file: IntakeFile): Promise<Result<void>> {
  if (file.betaReferenceCode !== undefined || file.passwordProtected) return ok(undefined);
  const beta = deps.beta ?? BETA_OFF;
  if (!beta.enabled) return ok(undefined);
  const outcome: HandoverOutcome = await handOver(
    {
      store: deps.store,
      bytes: deps.bytes,
      clock: deps.clock,
      sleep: deps.sleep,
      beta,
      handovers: deps.handovers ?? new HandoversUnderWay(),
    },
    file,
  );
  if (outcome.kind !== "handed") return ok(undefined);
  return deps.store.withSessionLock(file.sessionId, {}, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
    await tx.updateFile(
      file.fileId,
      { betaReferenceCode: outcome.referenceCode },
      { states: ["complete"] },
    );
    return ok(undefined);
  });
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
    // The file's write slot: a cut under way is waited for (BR8.1).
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

  const handed = await handOverOnce(deps, file);
  if (!handed.ok) return { result: handed, waited };

  // Every key the file may hold, then the check that none remains.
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
