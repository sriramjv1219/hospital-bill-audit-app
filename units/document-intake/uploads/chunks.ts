// W3: chunks and resume (code-generation Step 17; BR1.1, BR2.2, BR3.2, BR3.5, BR4.1, BR4.2, BR7.4,
// BR8.2; reliability-design section 6; R-18). A chunk is taken in three steps: under the lock, the
// checks and the mark that a chunk is being written (with, on the chunk at offset 0, the format
// check and the file's place in its document); the write to `c/<index>` outside the lock; then,
// under the lock again, the raise of `receivedBytes`, or, if the session's deletion started
// meanwhile, the chunk's deletion and SESSION_INVALID.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { AppendChunkInput, FileRefInput } from "@/contracts/types/interfaces/units";
import { newId } from "@/contracts/server/ids/newId";
import { fail, ok } from "@/contracts/server/errors/result";
import { chunkKey } from "@/units/document-intake/files/keys";
import { detectFormat, FORMAT_PROBE_BYTES } from "@/units/document-intake/model/formats";
import { placeFile } from "@/units/document-intake/model/placement";
import type { IntakeFile } from "@/units/document-intake/model/records";
import { RECEIVING_STATES } from "@/units/document-intake/model/states";
import type { IntakeTx } from "@/units/document-intake/store/store";
import {
  CHUNK_ABANDONED_MS,
  deleteKeys,
  keysOfFile,
  type IntakeDeps,
} from "@/units/document-intake/uploads/context";

const mismatch = (reason: string) => fail("UPLOAD_OFFSET_MISMATCH", reason);

/** `receivedOffset`: the bytes durably stored (BR3.2). */
export async function receivedOffset(
  deps: IntakeDeps,
  input: FileRefInput,
): Promise<Result<{ offset: number }>> {
  return deps.store.read(input.sessionId, async (reader) => {
    const file = await reader.file(input.fileId);
    if (!file || file.uploadState === "removed") return fail("NOT_FOUND", "no such file");
    return ok({ offset: file.receivedBytes });
  });
}

/**
 * Places a file whose first bytes show its format: a PDF in a new document of its own, a photo in
 * its grouping key's photo document or a new one, a replacement in the replaced page's document.
 */
async function place(tx: IntakeTx, file: IntakeFile, format: NonNullable<IntakeFile["format"]>) {
  if (file.documentId) return file.documentId;
  let replacedDocumentId;
  if (file.replacesPageId) {
    const page = (await tx.pages()).find((p) => p.pageId === file.replacesPageId);
    const owner = page ? await tx.file(page.fileId) : undefined;
    replacedDocumentId = owner?.documentId;
    if (!replacedDocumentId) return undefined;
  }
  const placement = placeFile(file, format, await tx.documents(), replacedDocumentId);
  if (placement.kind === "existing") return placement.documentId;
  const documentId = newId("DocumentId");
  await tx.insertDocument({
    documentId,
    sessionId: file.sessionId,
    groupingKey: file.groupingKey,
    kind: placement.documentKind,
    orderChanged: false,
  });
  return documentId;
}

/**
 * Clears a chunk's own write mark after its write or its raise failed, so the retry of the same
 * chunk need not wait 30 s (reliability-design section 6; Step 33). Only the mark this chunk set
 * is cleared: a later sender's mark, or a file that moved on, is left alone. The key may already
 * hold this chunk's bytes; the retry writes the same bytes to the same key. A failure here only
 * delays the retry until the mark counts as abandoned.
 */
async function clearOwnMark(
  deps: IntakeDeps,
  file: Pick<IntakeFile, "sessionId" | "fileId" | "chunkWriteStartedAt" | "receivedBytes">,
): Promise<void> {
  await deps.store
    .withSessionLock(file.sessionId, {}, async (tx) => {
      const current = await tx.file(file.fileId);
      if (
        current !== undefined &&
        current.chunkWriteStartedAt === file.chunkWriteStartedAt &&
        current.receivedBytes === file.receivedBytes
      ) {
        await tx.updateFile(
          file.fileId,
          { chunkWriteStartedAt: undefined },
          { states: RECEIVING_STATES },
        );
      }
      return ok(undefined);
    })
    .catch(() => undefined);
}

interface Started {
  readonly kind: "write" | "refused";
  readonly file: IntakeFile;
}

/** The chunk the step-1 checks look at: where it goes and how long it is, never its bytes. */
export interface ChunkPlace {
  readonly fileId: AppendChunkInput["fileId"];
  readonly offset: number;
  readonly size: number;
}

/**
 * The step-1 checks of a chunk, under the session lock and in this order: deletion started, file
 * present, file receiving, offset, another chunk being written, past the announced size, chunk
 * size. Shared by `appendChunk` and `checkChunk` (session-privacy R-12), so the two can never
 * answer differently. Answers the file when every check passes; writes nothing.
 */
export async function chunkChecks(
  tx: IntakeTx,
  chunk: ChunkPlace,
  now: number,
): Promise<Result<IntakeFile>> {
  const checklist = await tx.checklist();
  if (checklist?.deletionStartedAt !== undefined) {
    return fail("SESSION_INVALID", "the session's deletion has started");
  }
  const file = await tx.file(chunk.fileId);
  if (!file || file.uploadState === "removed") return fail("NOT_FOUND", "no such file");
  if (!RECEIVING_STATES.includes(file.uploadState)) return mismatch("file is not receiving");
  if (chunk.offset !== file.receivedBytes) return mismatch("offset is not the received bytes");
  const writing = file.chunkWriteStartedAt;
  if (writing !== undefined && now - writing < CHUNK_ABANDONED_MS) {
    return mismatch("another chunk of this file is being written");
  }
  if (chunk.offset + chunk.size > file.sizeBytes) {
    return fail("VALIDATION_FAILED", "chunk runs past the announced size");
  }
  const index = chunk.offset / file.chunkSize;
  const last = chunk.offset + chunk.size === file.sizeBytes;
  if (!Number.isInteger(index) || (!last && chunk.size !== file.chunkSize)) {
    return fail("VALIDATION_FAILED", "chunk does not match the announced chunk size");
  }
  return ok(file);
}

/**
 * The first chunk of a file with an unsupported format: the file is marked `refused` with
 * `UNSUPPORTED_FORMAT` (BR2.2). Answers the refused file, or a mismatch when the file changed.
 */
export async function refuseFormat(
  tx: IntakeTx,
  file: IntakeFile,
  now: number,
): Promise<Result<IntakeFile>> {
  const refused = await tx.updateFile(
    file.fileId,
    { uploadState: "refused", refusalCode: "UNSUPPORTED_FORMAT", lastWriteAt: now },
    { states: RECEIVING_STATES, splitAttempt: file.splitAttempt },
  );
  return refused ? ok(refused) : mismatch("file changed");
}

/** The answer to an unsupported format, once any key an abandoned earlier write left is deleted. */
export async function unsupportedFormat(
  deps: IntakeDeps,
  file: IntakeFile,
): Promise<Result<never>> {
  // The chunk is not written; any key an abandoned earlier write left is deleted too (BR8.2).
  // The refusal stands even if that delete must be retried by the clean-up job.
  await deleteKeys(deps, keysOfFile(file), "refusal");
  return fail("UNSUPPORTED_FORMAT", "only PDF, JPEG, PNG, WebP and HEIC files are accepted");
}

/**
 * True when the file can be placed without a write: it has a document already, it is no
 * replacement, or the page it replaces is in a document (the read-only half of `place`).
 */
export async function placeable(tx: IntakeTx, file: IntakeFile): Promise<boolean> {
  if (file.documentId || !file.replacesPageId) return true;
  const page = (await tx.pages()).find((p) => p.pageId === file.replacesPageId);
  const owner = page ? await tx.file(page.fileId) : undefined;
  return owner?.documentId !== undefined;
}

/** `appendChunk` (W3). */
export async function appendChunk(
  deps: IntakeDeps,
  input: AppendChunkInput,
): Promise<Result<void>> {
  const now = deps.clock.now();
  const bytes = input.bytes;
  // Step 1, under the lock: the checks, the format on the first chunk, and the mark.
  const started = await deps.store.withSessionLock<Started>(input.sessionId, {}, async (tx) => {
    const checked = await chunkChecks(
      tx,
      { fileId: input.fileId, offset: input.offset, size: bytes.byteLength },
      now,
    );
    if (!checked.ok) return checked;
    const file = checked.value;
    const patch: Partial<IntakeFile> = { chunkWriteStartedAt: now };
    if (input.offset === 0) {
      const format = detectFormat(bytes.subarray(0, FORMAT_PROBE_BYTES));
      if (!format) {
        const refused = await refuseFormat(tx, file, now);
        return refused.ok ? ok({ kind: "refused", file: refused.value }) : refused;
      }
      const documentId = await place(tx, file, format);
      if (!documentId) return fail("VALIDATION_FAILED", "the replaced page is not in a document");
      patch.format = format;
      patch.documentId = documentId;
    }
    const marked = await tx.updateFile(file.fileId, patch, {
      states: RECEIVING_STATES,
      splitAttempt: file.splitAttempt,
    });
    if (!marked) return mismatch("file changed");
    return ok({ kind: "write", file: marked });
  });
  if (!started.ok) return started;
  if (started.value.kind === "refused") return unsupportedFormat(deps, started.value.file);
  const file = started.value.file;
  const key = chunkKey(file.sessionId, file.fileId, input.offset / file.chunkSize, file.chunkCount);

  // Step 2, outside the lock: the write.
  const written = await deps.bytes.putChunk(key, bytes);
  if (!written.ok) {
    await clearOwnMark(deps, file);
    return fail("STORE_UNAVAILABLE", "chunk not stored");
  }

  // Step 3, under the lock: the raise, or the chunk's deletion when the session is ending.
  type Raise = "raised" | "ending" | "gone" | "moved";
  const raised = await deps.store.withSessionLock<Raise>(input.sessionId, {}, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist?.deletionStartedAt !== undefined) {
      // This write is no longer under way: the session's deletion need not wait for it.
      await tx.updateFile(file.fileId, { chunkWriteStartedAt: undefined });
      return ok("ending");
    }
    const current = await tx.file(file.fileId);
    // A file removed or refused meanwhile keeps no bytes: this chunk is deleted too.
    if (!current || !RECEIVING_STATES.includes(current.uploadState)) return ok("gone");
    // Only this chunk's own mark may be raised. A file reset to 0, or a later sender that took
    // over after 30 s, has moved on; the key is theirs now, so it is left alone.
    if (
      current.receivedBytes !== input.offset ||
      current.chunkWriteStartedAt !== file.chunkWriteStartedAt
    ) {
      return ok("moved");
    }
    const updated = await tx.updateFile(
      file.fileId,
      {
        receivedBytes: input.offset + bytes.byteLength,
        lastWriteAt: deps.clock.now(),
        chunkWriteStartedAt: undefined,
        uploadState: "receiving",
      },
      { states: RECEIVING_STATES, splitAttempt: file.splitAttempt },
    );
    return ok(updated ? "raised" : "moved");
  });
  if (!raised.ok) {
    // The raise was lost (a busy lock or a store outage): `receivedBytes` is unchanged, so the
    // offset still names only durably counted bytes, and the same chunk may be sent again at once.
    await clearOwnMark(deps, file);
    return raised;
  }
  switch (raised.value) {
    case "raised":
      return ok(undefined);
    case "ending":
      await deleteKeys(deps, [key], "session");
      return fail("SESSION_INVALID", "the session's deletion has started");
    case "gone":
      await deleteKeys(deps, [key], "removal");
      return fail("NOT_FOUND", "no such file");
    case "moved":
      return mismatch("file moved on while the chunk was written");
  }
}
