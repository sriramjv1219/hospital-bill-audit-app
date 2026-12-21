// W4: completing a file (code-generation Step 17; BR2.3, BR2.4, BR3.4 to BR3.8, BR3.10, BR6.2,
// BR8.2; reliability-design sections 3 and 5; R-01, R-13, R-04). Completion steps 1 to 10:
//   1 check (under the lock, nothing written); 2 join and hash (outside the lock);
//   3 permit (in the renderer client: busy leaves the file `receiving`);
//   4 start (under the lock: `splitting`, `splitAttempt = n`, `splitStartedAt`);
//   5 cut and 6 parts under `a<n>/` (in the renderer client, outside the lock);
//   7 commit (under the lock, only while still `splitting` at attempt n with no deletion mark);
//   8 after the commit, delete the original and the chunks;
//   9 a platform failure after the start puts the file back (R-13, R-04);
//   10 a renderer answer of damaged, encrypted or too-many-pages is an outcome, not a failure.
// The beta hand-over of BR8.5 keeps the original only in a beta session; the beta is off until
// its own group, so the original is always deleted here.
import "@/units/document-intake/boundary";
import type { Failure, Result } from "@/contracts/types/errors";
import type { FileRefInput } from "@/contracts/types/interfaces/units";
import type { DocumentType } from "@/contracts/types/shapes";
import { newCorrelationId, newId } from "@/contracts/server/ids/newId";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  chunkKeys,
  MAX_SPLIT_ATTEMPTS,
  originalKey,
  partKey,
} from "@/units/document-intake/files/keys";
import { answerByState, type StateAnswer } from "@/units/document-intake/model/answers";
import { checkPageLimit, MAX_PAGES, maxPagesFor } from "@/units/document-intake/model/limits";
import type {
  IntakeFile,
  IntakePage,
  RefusalCode,
  TypeSource,
} from "@/units/document-intake/model/records";
import { RECEIVING_STATES } from "@/units/document-intake/model/states";
import { matchTitleWords } from "@/units/document-intake/model/titleWords";
import type { CutOutcome } from "@/units/document-intake/render/intakeClient";
import type { IntakeTx } from "@/units/document-intake/store/store";
import { burstLabel } from "@/units/document-intake/telemetry/burst";
import {
  CUT_WAIT_REASON,
  logCompletion,
  logPermitsHeld,
  logRender,
  logRevert,
  type RevertReason,
} from "@/units/document-intake/telemetry/events";
import {
  deleteKeys,
  keysOfFile,
  waitWhileSplitting,
  type IntakeDeps,
  type NameMatches,
} from "@/units/document-intake/uploads/context";

const SESSION_ENDING = () => fail("SESSION_INVALID", "the session's deletion has started");

/** The fixed failure each refusal code answers with (BR2.5, BR3.7). */
export function refusalFailure(code: RefusalCode): Failure {
  if (code === "LIMIT_PAGES") return fail("LIMIT_PAGES", "session would pass 60 pages", MAX_PAGES);
  return fail(code, "file was refused");
}

/** The keys of one cut attempt's parts. */
export function attemptKeys(
  file: Pick<IntakeFile, "sessionId" | "fileId">,
  attempt: number,
): string[] {
  return Array.from({ length: 60 }, (_, i) => partKey(file.sessionId, file.fileId, attempt, i + 1));
}

/** The original and the chunks of a file: what step 8 deletes once the parts are committed. */
function sourceKeys(file: Pick<IntakeFile, "sessionId" | "fileId" | "chunkCount">): string[] {
  return [
    ...chunkKeys(file.sessionId, file.fileId, file.chunkCount),
    originalKey(file.sessionId, file.fileId),
  ];
}

/** Answers a state's `done` or `refuse`; `run` and `wait` are the caller's. */
function settled(answer: StateAnswer): Result<void> | undefined {
  if (answer.kind === "done") return ok(undefined);
  if (answer.kind === "refuse") return answer.failure;
  return undefined;
}

/**
 * Refuses a file under the lock (only while `condition` holds), then deletes every key it may hold
 * before answering (BR8.2). A delete that fails is logged as retried, and the clean-up job deletes
 * the keys of a refused file; the refusal stands.
 */
async function refuse(
  deps: IntakeDeps,
  file: IntakeFile,
  code: RefusalCode,
  condition: { readonly states: IntakeFile["uploadState"][]; readonly splitAttempt: number },
): Promise<Result<void>> {
  const refused = await deps.store.withSessionLock(file.sessionId, {}, async (tx) => {
    const updated = await tx.updateFile(
      file.fileId,
      {
        uploadState: "refused",
        refusalCode: code,
        splitStartedAt: undefined,
        lastWriteAt: deps.clock.now(),
      },
      condition,
    );
    if (updated) await tx.deletePagesOf(file.fileId);
    return ok(updated !== undefined);
  });
  if (!refused.ok) return refused;
  if (!refused.value) {
    // The file moved on (the clean-up job reset it, or it was removed): only this attempt's
    // parts are ours to delete.
    if (condition.states.includes("splitting")) {
      await deleteKeys(deps, attemptKeys(file, condition.splitAttempt), "stuck-reset");
    }
    return answerAfterChange(deps, file);
  }
  await deleteKeys(deps, keysOfFile(file), "refusal");
  return refusalFailure(code);
}

/** When a write found the file moved on: answer by its state now. */
async function answerAfterChange(deps: IntakeDeps, file: IntakeFile): Promise<Result<void>> {
  const now = await deps.store.read(file.sessionId, async (reader) => {
    const checklist = await reader.checklist();
    return ok({
      ending: checklist?.deletionStartedAt !== undefined,
      file: await reader.file(file.fileId),
    });
  });
  if (!now.ok) return now;
  if (now.value.ending) return SESSION_ENDING();
  if (!now.value.file) return fail("NOT_FOUND", "no such file");
  const answer = answerByState("completeFile", now.value.file);
  return settled(answer) ?? fail("STORE_UNAVAILABLE", CUT_WAIT_REASON);
}

/**
 * Step 9: a started cut that failed for a platform reason. The `a<n>/` keys are deleted first;
 * then, in one statement and only while the file is still `splitting` at attempt n, it goes back
 * to `receiving` with `splitAttempt = n - 1` (R-13). If the keys could not be deleted, the file
 * goes back with `splitAttempt` kept and `cleanupPending` set, and the clean-up job deletes them
 * and lowers the number (R-04). Either way no attempt is used up.
 */
async function revert(
  deps: IntakeDeps,
  file: IntakeFile,
  attempt: number,
  reason: RevertReason,
): Promise<Result<void>> {
  const deleted = await deleteKeys(deps, attemptKeys(file, attempt), "stuck-reset");
  const cleanupPending = !deleted.ok;
  const reverted = await deps.store.withSessionLock(file.sessionId, {}, async (tx) => {
    const patch = cleanupPending
      ? { uploadState: "receiving" as const, splitStartedAt: undefined, cleanupPending: true }
      : { uploadState: "receiving" as const, splitStartedAt: undefined, splitAttempt: attempt - 1 };
    const updated = await tx.updateFile(file.fileId, patch, {
      states: ["splitting"],
      splitAttempt: attempt,
    });
    return ok(updated !== undefined);
  });
  if (reverted.ok && reverted.value) logRevert(reason, cleanupPending);
  return fail("STORE_UNAVAILABLE", "the file could not be cut now; try again");
}

/** The suggested type of a cut file (BR6.2): the PDF's words, else the file-name match. */
function suggestedType(
  file: IntakeFile,
  text: string,
  nameMatch: DocumentType | undefined,
): { documentType: DocumentType; typeSource: TypeSource } | undefined {
  if (file.typeCorrectedByUser || file.typeSource === "family") return undefined;
  if (file.format === "pdf") {
    const fromWords = matchTitleWords(text);
    if (fromWords) return { documentType: fromWords, typeSource: "pdf-words" };
  }
  if (nameMatch) return { documentType: nameMatch, typeSource: "file-name" };
  return undefined;
}

type Commit =
  | { readonly kind: "complete" }
  | { readonly kind: "refuse"; readonly code: RefusalCode }
  | { readonly kind: "moved" };

/** Step 7, inside the lock. */
async function commitCut(
  tx: IntakeTx,
  file: IntakeFile,
  attempt: number,
  outcome: Extract<CutOutcome, { kind: "ok" }>,
  nameMatch: DocumentType | undefined,
  now: number,
): Promise<Result<Commit>> {
  const checklist = await tx.checklist();
  if (checklist?.deletionStartedAt !== undefined) return ok({ kind: "moved" });
  const current = await tx.file(file.fileId);
  if (!current || current.uploadState !== "splitting" || current.splitAttempt !== attempt) {
    return ok({ kind: "moved" });
  }
  const pages = outcome.parts.length;
  // The whole file's format must be the one its first bytes showed (W4 step 3).
  if (pages < 1 || (outcome.format !== undefined && outcome.format !== current.format)) {
    return ok({ kind: "refuse", code: "FILE_DAMAGED" });
  }
  if (current.replacesPageId) {
    if (pages !== 1) return ok({ kind: "refuse", code: "REPLACEMENT_NOT_ONE_PAGE" });
  } else {
    const others = (await tx.files()).filter((f) => f.fileId !== current.fileId);
    if (checkPageLimit(others, pages)) return ok({ kind: "refuse", code: "LIMIT_PAGES" });
  }
  const newPages: IntakePage[] = outcome.parts.map((_, i) => ({
    pageId: newId("PageId"),
    fileId: current.fileId,
    pageNumber: i + 1,
    readState: "waiting",
    reuploadRequested: false,
    reuploadSkipped: false,
  }));
  await tx.deletePagesOf(current.fileId);
  await tx.insertPages(newPages);
  const type = suggestedType(current, outcome.text, nameMatch);
  const updated = await tx.updateFile(
    current.fileId,
    {
      uploadState: "complete",
      pageCount: pages,
      lastWriteAt: now,
      ...(type ?? {}),
    },
    { states: ["splitting"], splitAttempt: attempt },
  );
  if (!updated) return ok({ kind: "moved" });
  // A photo's suggestion applies to every photo of its document the family has not typed (BR6.2).
  if (type && current.format !== "pdf" && current.documentId) {
    for (const sibling of await tx.files()) {
      if (
        sibling.fileId !== current.fileId &&
        sibling.documentId === current.documentId &&
        sibling.uploadState !== "removed" &&
        !sibling.typeCorrectedByUser &&
        (sibling.typeSource === "none" || sibling.typeSource === "file-name")
      ) {
        await tx.updateFile(sibling.fileId, type);
      }
    }
  }
  return ok({ kind: "complete" });
}

/** Steps 4 to 10 for a file found ready to cut. */
async function cutAndCommit(
  deps: IntakeDeps,
  names: NameMatches,
  file: IntakeFile,
): Promise<Result<void> | "started-elsewhere"> {
  let attempt = 0;
  let elsewhere = false;
  const requestId = newCorrelationId();
  const startedAt = deps.clock.now();
  const answer = await deps.client.cut({
    sessionId: file.sessionId,
    fileId: file.fileId,
    requestId,
    mode: "intake-cut",
    maxPages: maxPagesFor(file),
    originalKey: originalKey(file.sessionId, file.fileId),
    partKey: (k) => partKey(file.sessionId, file.fileId, attempt, k),
    // Step 4, once the permit is held.
    start: () =>
      deps.store.withSessionLock(file.sessionId, {}, async (tx) => {
        const checklist = await tx.checklist();
        if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
        const current = await tx.file(file.fileId);
        if (!current) return fail("NOT_FOUND", "no such file");
        if (current.uploadState === "splitting") {
          elsewhere = true;
          return fail("STORE_UNAVAILABLE", CUT_WAIT_REASON);
        }
        const settledAnswer = settled(answerByState("completeFile", current));
        if (settledAnswer) {
          elsewhere = true;
          return fail("STORE_UNAVAILABLE", CUT_WAIT_REASON);
        }
        const n = current.splitAttempt + 1;
        const started = await tx.updateFile(
          file.fileId,
          { uploadState: "splitting", splitAttempt: n, splitStartedAt: deps.clock.now() },
          { states: RECEIVING_STATES, splitAttempt: current.splitAttempt },
        );
        if (!started) {
          elsewhere = true;
          return fail("STORE_UNAVAILABLE", CUT_WAIT_REASON);
        }
        attempt = n;
        return ok(undefined);
      }),
  });
  if (!answer.ok) return elsewhere ? "started-elsewhere" : answer;
  const { outcome } = answer.value;
  logRender({
    mode: "intake-cut",
    outcome: outcome.kind,
    durationMs: deps.clock.now() - startedAt,
    permitWaitMs: answer.value.permitWaitedMs,
    runs: answer.value.runs,
    ...(outcome.kind === "ok"
      ? { pageCount: outcome.pageCount, partCount: outcome.parts.length }
      : {}),
    requestId,
  });
  const atAttempt = { states: ["splitting" as const], splitAttempt: attempt };
  switch (outcome.kind) {
    case "unreachable":
      return revert(deps, file, attempt, "renderer-unreachable");
    case "store-error":
      return revert(deps, file, attempt, "store-error");
    case "encrypted":
    case "wrong-password":
      return lockFile(deps, file, attempt);
    case "damaged":
    case "timeout":
    case "memory":
      return refuse(deps, file, "FILE_DAMAGED", atAttempt);
    case "too-many-pages":
      return refuse(
        deps,
        file,
        file.replacesPageId ? "REPLACEMENT_NOT_ONE_PAGE" : "LIMIT_PAGES",
        atAttempt,
      );
    case "ok":
      return commitOk(deps, names, file, attempt, outcome);
  }
}

/** An encrypted PDF: `locked` until the family types its password (W5). */
async function lockFile(
  deps: IntakeDeps,
  file: IntakeFile,
  attempt: number,
): Promise<Result<void>> {
  const locked = await deps.store.withSessionLock(file.sessionId, {}, async (tx) => {
    const updated = await tx.updateFile(
      file.fileId,
      { uploadState: "locked", passwordProtected: true, splitStartedAt: undefined },
      { states: ["splitting"], splitAttempt: attempt },
    );
    return ok(updated !== undefined);
  });
  if (!locked.ok) return locked;
  if (!locked.value) return answerAfterChange(deps, file);
  // The original stays for the unlock; the chunks are no longer needed.
  await deleteKeys(deps, chunkKeys(file.sessionId, file.fileId, file.chunkCount), "release");
  return fail("PASSWORD_REQUIRED", "file is protected");
}

/** Steps 7 and 8 for parts the renderer answered. */
async function commitOk(
  deps: IntakeDeps,
  names: NameMatches,
  file: IntakeFile,
  attempt: number,
  outcome: Extract<CutOutcome, { kind: "ok" }>,
): Promise<Result<void>> {
  const nameMatch = names.take(file.sessionId, file.fileId);
  const committed = await deps.store.withSessionLock(file.sessionId, {}, (tx) =>
    commitCut(tx, file, attempt, outcome, nameMatch, deps.clock.now()),
  );
  if (!committed.ok) {
    // The commit was lost: put the file back (step 9).
    names.set(file.sessionId, file.fileId, nameMatch);
    return revert(deps, file, attempt, "commit-lost");
  }
  switch (committed.value.kind) {
    case "complete":
      // Step 8: only the parts remain (BR3.8).
      await deleteKeys(deps, sourceKeys(file), "release");
      return ok(undefined);
    case "refuse":
      return refuse(deps, file, committed.value.code, {
        states: ["splitting"],
        splitAttempt: attempt,
      });
    case "moved":
      // The sweep reset the file or the session is ending: only this attempt's keys go.
      names.set(file.sessionId, file.fileId, nameMatch);
      await deleteKeys(deps, attemptKeys(file, attempt), "stuck-reset");
      return answerAfterChange(deps, file);
  }
}

/** Steps 1 to 10 for one call, answering by state first (BR3.10). */
async function completeOnce(
  deps: IntakeDeps,
  names: NameMatches,
  input: FileRefInput,
): Promise<{ result: Result<void>; waited: boolean }> {
  let waited = false;
  // At most one bounded wait: a cut under way is waited for, then the call answers by the state.
  for (let round = 0; round < 2; round += 1) {
    // Step 1, under the lock; nothing is written.
    const checked = await deps.store.withSessionLock(input.sessionId, {}, async (tx) => {
      const checklist = await tx.checklist();
      if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
      const file = await tx.file(input.fileId);
      if (!file) return fail("NOT_FOUND", "no such file");
      return ok(file);
    });
    if (!checked.ok) return { result: checked, waited };
    let file = checked.value;
    let answer = answerByState("completeFile", file);
    if (answer.kind === "wait") {
      if (waited) return { result: fail("STORE_UNAVAILABLE", CUT_WAIT_REASON), waited };
      waited = true;
      const after = await waitWhileSplitting(deps, input.sessionId, input.fileId);
      if (!after.ok) return { result: after, waited };
      if (!after.value) return { result: fail("NOT_FOUND", "no such file"), waited };
      file = after.value;
      answer = answerByState("completeFile", file);
    }
    const done = settled(answer);
    if (done) return { result: done, waited };
    if (answer.kind === "wait")
      return { result: fail("STORE_UNAVAILABLE", CUT_WAIT_REASON), waited };

    // A sixth needed cut refuses the file (reliability-design section 3).
    if (file.splitAttempt >= MAX_SPLIT_ATTEMPTS) {
      const result = await refuse(deps, file, "FILE_DAMAGED", {
        states: [...RECEIVING_STATES],
        splitAttempt: file.splitAttempt,
      });
      return { result, waited };
    }

    // Step 2: every byte arrived and its SHA-256 matches (BR3.4).
    const joined =
      file.receivedBytes === file.sizeBytes
        ? await deps.bytes.joinChunks(
            chunkKeys(file.sessionId, file.fileId, file.chunkCount),
            originalKey(file.sessionId, file.fileId),
            file.sizeBytes,
          )
        : undefined;
    if (joined && !joined.ok && joined.error.code !== "VALIDATION_FAILED") {
      return { result: joined, waited };
    }
    if (
      !joined?.ok ||
      joined.value.sha256 !== file.sha256 ||
      joined.value.sizeBytes !== file.sizeBytes
    ) {
      return { result: await resetForResend(deps, file), waited };
    }

    const cut = await cutAndCommit(deps, names, file);
    if (cut !== "started-elsewhere") return { result: cut, waited };
    // Another call started the cut after this one's check: take the bounded wait (section 5).
  }
  return { result: fail("STORE_UNAVAILABLE", CUT_WAIT_REASON), waited };
}

/**
 * CHECKSUM_MISMATCH (BR3.4): the received bytes are deleted, then the file goes back to
 * `announced` at 0 so the screen sends it again. If the delete fails the file is left as it was
 * and the call answers STORE_UNAVAILABLE, so the retry meets the same check.
 */
async function resetForResend(deps: IntakeDeps, file: IntakeFile): Promise<Result<void>> {
  const deleted = await deleteKeys(deps, sourceKeys(file), "refusal");
  if (!deleted.ok) return deleted;
  const reset = await deps.store.withSessionLock(file.sessionId, {}, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
    const updated = await tx.updateFile(
      file.fileId,
      {
        uploadState: "announced",
        receivedBytes: 0,
        chunkWriteStartedAt: undefined,
        lastWriteAt: deps.clock.now(),
      },
      { states: RECEIVING_STATES, splitAttempt: file.splitAttempt },
    );
    return ok(updated !== undefined);
  });
  if (!reset.ok) return reset;
  if (!reset.value) return answerAfterChange(deps, file);
  return fail("CHECKSUM_MISMATCH", "the received bytes do not match; send the file again");
}

/** W4 `completeFile`, with its completion line (burst, outcome, duration). */
export async function completeFile(
  deps: IntakeDeps,
  names: NameMatches,
  input: FileRefInput,
): Promise<{ result: Result<void>; waited: boolean }> {
  const startedAt = deps.clock.now();
  const earlier = await deps.arrivals.arrive().catch(() => 0);
  const answer = await completeOnce(deps, names, input);
  logCompletion(answer.result, deps.clock.now() - startedAt, burstLabel(earlier) === "yes");
  if (deps.permits) {
    const held = await deps.permits.held().catch(() => undefined);
    if (held !== undefined) logPermitsHeld(held);
  }
  return answer;
}
