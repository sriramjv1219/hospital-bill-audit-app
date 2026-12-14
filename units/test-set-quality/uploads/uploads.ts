import "@/units/test-set-quality/boundary";
import type { Result } from "@/contracts/types/errors";
import type { TestBillId, UploadId } from "@/contracts/types/ids";
import type { TestPageFile } from "@/contracts/types/interfaces/units";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import {
  CHUNK_SIZE,
  CompleteUploadInput,
  CreateUploadInput,
  MAX_TEST_BILL_PAGES,
  PutChunkInput,
  ReadTestPageInput,
} from "@/contracts/server/schemas/operations";
import { billPageKey, billRenderKey, uploadChunkKey } from "@/units/test-set-quality/files/keys";
import type { ObjectStore, UsageSource } from "@/units/test-set-quality/files/objectStore";
import { checkQuota } from "@/units/test-set-quality/files/quota";
import type {
  BillFileRecord,
  TestBillRecord,
  UploadSessionRecord,
} from "@/units/test-set-quality/model/entities";
import { canRegisterReal } from "@/units/test-set-quality/model/residency";
import type { Renderer } from "@/units/test-set-quality/render/pool";
import { isPng } from "@/units/test-set-quality/render/protocol";
import {
  authorize,
  instantOf,
  LABELLERS,
  OPS,
  parse,
  runOperation,
  type OperationDeps,
} from "@/units/test-set-quality/run";
import type { TestSetStore } from "@/units/test-set-quality/store/store";

/*
 * Redacted page uploads and page serving (W1 step 5; BR2.1, CN-TQ1; NFR7.5, NFR7.7, NFR3.9,
 * NFR8.6; security-design sections 3 to 5; code-generation Step 18). A page arrives in chunks of at
 * most 4 MiB under `uploads/<uploadId>/`; completion streams them in order into
 * `bills/<id>/page-NN.*`, computing SHA-256 and checking the signature in the same pass; a PDF is
 * then checked and drawn by the sandboxed renderer in one call. The BillFile row is written only
 * after the check passes. A failed check deletes the new object, its picture and the chunks; a
 * failed insert deletes the object and its picture in the same request.
 */

/** What uploads need. */
export interface UploadDeps extends OperationDeps {
  readonly store: TestSetStore;
  readonly files: ObjectStore;
  readonly renderer: Renderer;
  readonly usage?: UsageSource;
  readonly quotas?: { readonly pages?: number; readonly working?: number };
}

/** How long an upload session stays open (CN-TQ1). */
export const UPLOAD_LIFETIME_MS = 24 * 60 * 60 * 1000;

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The size chunk `n` of an upload must have. */
export function chunkSize(
  upload: Pick<UploadSessionRecord, "totalBytes" | "chunkCount">,
  n: number,
): number {
  return n < upload.chunkCount
    ? CHUNK_SIZE
    : upload.totalBytes - CHUNK_SIZE * (upload.chunkCount - 1);
}

/** A request ID for the renderer protocol. */
function renderRequestId(): string {
  return `req_${newId("JobId").slice("job_".length)}`;
}

/**
 * Whether a bill takes redacted pages: a consented bill awaiting the identifier check (W1), or a
 * beta bill still awaiting the redaction of its original (W8; BR2.6).
 */
export function takesPages(bill: Pick<TestBillRecord, "source" | "state">): boolean {
  return (
    (bill.source === "consented" && bill.state === "awaiting-check") ||
    (bill.source === "beta" && bill.state === "awaiting-redaction")
  );
}

/** Create a session: the bill must take pages (consented awaiting the check, or beta in redaction). */
export function createUpload(
  deps: UploadDeps,
  raw: unknown,
): Promise<Result<{ uploadId: UploadId; expiresAt: string }>> {
  return runOperation(deps, "createUpload", async () => {
    const input = parse(CreateUploadInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: OPS,
      action: "write",
      targetType: "test-bill",
      targetId: i.testBillId,
    });
    if (!allowed.ok) return allowed;
    const now = deps.clock.now();
    const upload: UploadSessionRecord = {
      uploadId: newId("UploadId"),
      testBillId: i.testBillId,
      pageNumber: i.pageNumber,
      format: i.format,
      totalBytes: i.totalBytes,
      chunkCount: i.chunkCount,
      chunks: {},
      state: "open",
      createdBy: i.staffId,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + UPLOAD_LIFETIME_MS).toISOString(),
    };
    return deps.store.transaction("app", async (tx) => {
      if (!canRegisterReal(await tx.decisionInForce())) {
        return fail("REAL_BILLS_NOT_ALLOWED", "no residency decision is in force");
      }
      const bill = await tx.bill(i.testBillId);
      if (!bill || !takesPages(bill)) {
        return fail("NOT_FOUND", "no test bill awaiting its pages");
      }
      const files = await tx.billFiles(i.testBillId);
      if (files.some((f) => f.kind === "redacted" && f.pageNumber === i.pageNumber)) {
        return fail("VALIDATION_FAILED", "pageNumber is already uploaded");
      }
      if (files.filter((f) => f.kind === "redacted").length >= MAX_TEST_BILL_PAGES) {
        return fail("VALIDATION_FAILED", "a bill has at most 60 pages");
      }
      await tx.insertUpload(upload);
      return ok({ uploadId: upload.uploadId, expiresAt: upload.expiresAt });
    });
  });
}

function openUpload(
  upload: UploadSessionRecord | undefined,
  testBillId: TestBillId,
  now: number,
): upload is UploadSessionRecord {
  return (
    upload !== undefined &&
    upload.testBillId === testBillId &&
    upload.state === "open" &&
    Date.parse(upload.expiresAt) > now
  );
}

/** Put one chunk of at most 4 MiB; a repeat is accepted only with the same length. */
export function putChunk(deps: UploadDeps, raw: unknown): Promise<Result<void>> {
  return runOperation(deps, "putChunk", async () => {
    const input = parse(PutChunkInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: OPS,
      action: "write",
      targetType: "test-bill",
      targetId: i.testBillId,
    });
    if (!allowed.ok) return allowed;
    const found = await deps.store.transaction("app", async (tx) =>
      ok(await tx.upload(i.uploadId)),
    );
    if (!found.ok) return found;
    const upload = found.value;
    if (!openUpload(upload, i.testBillId, deps.clock.now()))
      return fail("NOT_FOUND", "no open upload");
    if (i.n > upload.chunkCount)
      return fail("VALIDATION_FAILED", "n is past the declared chunk count");
    if (i.bytes.byteLength !== chunkSize(upload, i.n)) {
      return fail("VALIDATION_FAILED", "bytes is not the declared chunk size");
    }
    const earlier = upload.chunks[String(i.n)];
    if (earlier !== undefined && earlier !== i.bytes.byteLength) {
      return fail("VALIDATION_FAILED", "a repeated chunk must have the same length");
    }
    const stored = await deps.files.put(uploadChunkKey(i.uploadId, i.n), i.bytes);
    if (!stored.ok) return stored;
    return deps.store.transaction("app", async (tx) => {
      const current = await tx.upload(i.uploadId, { forUpdate: true });
      if (!openUpload(current, i.testBillId, deps.clock.now()))
        return fail("NOT_FOUND", "no open upload");
      await tx.updateUpload({
        ...current,
        chunks: { ...current.chunks, [String(i.n)]: i.bytes.byteLength },
      });
      return okVoid();
    });
  });
}

async function* chunksOf(
  files: ObjectStore,
  upload: UploadSessionRecord,
): AsyncGenerator<Uint8Array> {
  for (let n = 1; n <= upload.chunkCount; n += 1) {
    const part = await files.get(uploadChunkKey(upload.uploadId, n));
    if (!part.ok) throw new ChunkMissing();
    yield* part.value;
  }
}

class ChunkMissing extends Error {}

async function deleteAll(files: ObjectStore, keys: readonly string[]): Promise<void> {
  // Best effort in the request; anything left is removed by the orphan sweep (Group 2).
  await Promise.all(keys.map((k) => files.delete(k)));
}

/** Complete: quota, streamed join with fingerprint and signature, PDF check and picture, BillFile row. */
export function completeUpload(
  deps: UploadDeps,
  raw: unknown,
): Promise<Result<{ pageNumber: number; sha256: string }>> {
  return runOperation(deps, "completeUpload", async () => {
    const input = parse(CompleteUploadInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: OPS,
      action: "write",
      targetType: "test-bill",
      targetId: i.testBillId,
    });
    if (!allowed.ok) return allowed;
    const found = await deps.store.transaction("app", async (tx) =>
      ok(await tx.upload(i.uploadId)),
    );
    if (!found.ok) return found;
    const upload = found.value;
    if (!openUpload(upload, i.testBillId, deps.clock.now()))
      return fail("NOT_FOUND", "no open upload");
    for (let n = 1; n <= upload.chunkCount; n += 1) {
      if (upload.chunks[String(n)] !== chunkSize(upload, n)) {
        return fail("VALIDATION_FAILED", `chunk ${n} is missing`);
      }
    }
    const chunkKeys = Array.from({ length: upload.chunkCount }, (_, k) =>
      uploadChunkKey(upload.uploadId, k + 1),
    );
    // The 95% refusal comes first: nothing is stored when the file area is nearly full.
    const quota = await checkQuota(deps.usage, "working", deps.quotas?.working);
    if (!quota.ok) return refuse(quota);
    const pageKey = billPageKey(upload.testBillId, upload.pageNumber, upload.format);
    const pictureKey = billRenderKey(upload.testBillId, upload.pageNumber);
    const magic = upload.format === "pdf" ? PDF_MAGIC : PNG_MAGIC;
    const head: number[] = [];
    const pdfParts: Uint8Array[] = [];
    let stored;
    try {
      stored = await deps.files.put(
        pageKey,
        { stream: chunksOf(deps.files, upload), sizeBytes: upload.totalBytes },
        {
          contentType: upload.format === "pdf" ? "application/pdf" : "image/png",
          onChunk: (chunk) => {
            for (let k = 0; head.length < magic.length && k < chunk.length; k += 1)
              head.push(chunk[k]!);
            if (upload.format === "pdf") pdfParts.push(chunk);
          },
        },
      );
    } catch (error) {
      if (!(error instanceof ChunkMissing)) throw error;
      stored = fail("VALIDATION_FAILED", "a chunk is missing");
    }
    if (!stored.ok) {
      await deleteAll(deps.files, [pageKey]);
      return refuse(stored);
    }
    if (!magic.every((b, k) => head[k] === b)) {
      await deleteAll(deps.files, [pageKey, ...chunkKeys]);
      return refuse(fail("VALIDATION_FAILED", "the page is not the declared format"));
    }
    if (upload.format === "pdf") {
      const file = new Uint8Array(upload.totalBytes);
      let at = 0;
      for (const p of pdfParts) {
        file.set(p, at);
        at += p.byteLength;
      }
      const checked = await deps.renderer.check(file, renderRequestId());
      if (!checked.ok) {
        await deleteAll(deps.files, [pageKey]);
        return refuse(checked);
      }
      const r = checked.value;
      const flagged = r.outcome === "ok" && r.flags ? Object.values(r.flags).some(Boolean) : true;
      if (r.outcome !== "ok" || flagged || r.pageCount !== 1 || !r.png || !isPng(r.png)) {
        await deleteAll(deps.files, [pageKey, ...chunkKeys]);
        return refuse(fail("VALIDATION_FAILED", "a redacted PDF page must be one plain page"));
      }
      const picture = await deps.files.put(pictureKey, r.png, { contentType: "image/png" });
      if (!picture.ok) {
        await deleteAll(deps.files, [pageKey, pictureKey]);
        return refuse(picture);
      }
    }
    const record: BillFileRecord = {
      testBillId: upload.testBillId,
      kind: "redacted",
      pageNumber: upload.pageNumber,
      fileFormat: upload.format,
      sha256: stored.value.sha256,
      sizeBytes: stored.value.sizeBytes,
      storedAt: instantOf(deps.clock),
      pageCount: 1,
      pagesRendered: 1,
      renderAttempts: 0,
    };
    const written = await deps.store.transaction("app", async (tx) => {
      const current = await tx.upload(upload.uploadId, { forUpdate: true });
      if (!openUpload(current, i.testBillId, deps.clock.now()))
        return fail("NOT_FOUND", "no open upload");
      const bill = await tx.bill(upload.testBillId, { forUpdate: true });
      // The bill may have been withdrawn or deleted while the page streamed.
      if (!bill || !takesPages(bill)) return fail("NOT_FOUND", "the bill no longer takes pages");
      await tx.insertBillFile(record);
      await tx.updateBill({ ...bill, redactedBy: i.staffId });
      await tx.updateUpload({ ...current, state: "completed", closedAt: instantOf(deps.clock) });
      return ok({ pageNumber: upload.pageNumber, sha256: record.sha256 });
    });
    if (!written.ok) {
      await deleteAll(deps.files, [pageKey, pictureKey]);
      return refuse(written);
    }
    await deleteAll(deps.files, chunkKeys);
    log("test-set.upload-completed", {
      count: 1,
      testBillId: upload.testBillId,
      uploadId: upload.uploadId,
    });
    return written;
  });
}

function refuse<T>(answer: Result<T> & { ok: false }): Result<never> {
  log("test-set.upload-refused", { code: answer.error.code });
  return answer;
}

/**
 * One redacted page's picture (security-design section 5): a PNG page as stored, a PDF page's
 * picture (drawn on demand and stored when missing). In-set bills and bills awaiting the identifier
 * check only (the check needs the pages, W4). Each page writes one access-log entry.
 */
export function readPage(deps: UploadDeps, raw: unknown): Promise<Result<TestPageFile>> {
  return runOperation(deps, "readPage", async () => {
    const input = parse(ReadTestPageInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: LABELLERS,
      action: "read",
      targetType: "test-bill",
      targetId: i.testBillId,
    });
    if (!allowed.ok) return allowed;
    const found = await deps.store.transaction("app", async (tx) => {
      const bill = await tx.bill(i.testBillId);
      if (!bill || (bill.state !== "in-set" && bill.state !== "awaiting-check")) {
        return fail("NOT_FOUND", "no such page");
      }
      const file = (await tx.billFiles(i.testBillId)).find(
        (f) => f.kind === "redacted" && f.pageNumber === i.page,
      );
      return file ? ok(file) : fail("NOT_FOUND", "no such page");
    });
    if (!found.ok) return found;
    const file = found.value;
    const filename = `page-${String(i.page).padStart(2, "0")}.png`;
    const max = 25_000_000;
    if (file.fileFormat === "png") {
      const bytes = await deps.files.getBytes(
        billPageKey(file.testBillId, file.pageNumber, "png"),
        max,
      );
      return bytes.ok ? ok({ bytes: bytes.value, contentType: "image/png", filename }) : bytes;
    }
    const pictureKey = billRenderKey(file.testBillId, file.pageNumber);
    const picture = await deps.files.getBytes(pictureKey, 64 * 1024 * 1024);
    if (picture.ok) return ok({ bytes: picture.value, contentType: "image/png", filename });
    if (picture.error.code !== "NOT_FOUND") return picture;
    const source = await deps.files.getBytes(
      billPageKey(file.testBillId, file.pageNumber, "pdf"),
      max,
    );
    if (!source.ok) return source;
    const drawn = await deps.renderer.page(source.value, 1, renderRequestId());
    if (!drawn.ok) return drawn;
    if (drawn.value.outcome !== "ok" || !drawn.value.png) {
      return fail("STORE_UNAVAILABLE", "the page could not be drawn");
    }
    // Stored at the same key, so the next opening is fast; the bytes are what the upload made.
    await deps.files.put(pictureKey, drawn.value.png, { contentType: "image/png" });
    return ok({ bytes: drawn.value.png, contentType: "image/png", filename });
  });
}
