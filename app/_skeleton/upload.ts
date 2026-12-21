// The browser side of the chunked upload protocol (D-CD3, D-CD16; US2.1): announce the
// file with its SHA-256, send it in 4 MiB chunks at the server's offset, resume from the
// HEAD offset after a mismatch, then complete.
import type { ApiFailure, ApiRequest, ApiResult } from "./api";

/** The upload chunk size the contract fixes (D-CD16); the server also returns it. */
export const CHUNK_SIZE = 4_194_304;

/** How many offset mismatches in a row the browser recovers from before giving up. */
export const MAX_RESYNCS = 3;

/** The calls an upload needs; the screen passes `api`, tests pass a fake. */
export type ApiCall = <T>(
  method: string,
  path: string,
  request?: ApiRequest,
) => Promise<ApiResult<T>>;

/** A file the user chose: what an upload needs from a browser `File`. */
export interface UploadSource {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** The byte ranges `[start, end)` a file of `size` bytes is sent in. */
export function chunkRanges(size: number, chunkSize: number = CHUNK_SIZE): [number, number][] {
  const ranges: [number, number][] = [];
  for (let start = 0; start < size; start += chunkSize) {
    ranges.push([start, Math.min(start + chunkSize, size)]);
  }
  return ranges;
}

/** The SHA-256 of `bytes` as lower-case hex, computed in the browser (D-CD3). */
export async function sha256Hex(
  bytes: Uint8Array,
  subtle: SubtleCrypto = crypto.subtle,
): Promise<string> {
  const digest = new Uint8Array(await subtle.digest("SHA-256", bytes as unknown as BufferSource));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The media type announced for a file; an unknown type is sent as a generic binary. */
export function mediaTypeOf(file: UploadSource): string {
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(file.type) ? file.type : "application/octet-stream";
}

/** The file name announced for a file: at most 255 characters, never empty. */
export function announcedName(file: UploadSource): string {
  const name = file.name.trim();
  return (name.length > 0 ? name : "document").slice(0, 255);
}

/**
 * The grouping key announced for a file (document-intake BR4.1, CN-DI2). The skeleton screen
 * makes each file its own document, so the key is taken from the file's own fingerprint; the
 * family screen (family-ui) gives photos of one camera run or picker choice one shared key.
 */
export function groupingKeyOf(sha256: string): string {
  return `f${sha256.slice(0, 32)}`;
}

export type UploadOutcome = { readonly ok: true; readonly fileId: string } | ApiFailure;

/**
 * Uploads one file. `onProgress` gets the fraction sent, from 0 to 1. After an
 * `UPLOAD_OFFSET_MISMATCH` the browser asks the server for its offset and carries on from
 * there, up to {@link MAX_RESYNCS} times in a row.
 */
export async function uploadFile(
  file: UploadSource,
  call: ApiCall,
  onProgress: (fraction: number) => void = () => undefined,
  subtle?: SubtleCrypto,
): Promise<UploadOutcome> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha256 = await sha256Hex(bytes, subtle);
  const announced = await call<{ fileId: string; chunkSize: number }>("POST", "/uploads", {
    json: {
      fileName: announcedName(file),
      sizeBytes: bytes.byteLength,
      sha256,
      mediaType: mediaTypeOf(file),
      groupingKey: groupingKeyOf(sha256),
    },
  });
  if (!announced.ok) return announced;
  const { fileId } = announced.data;
  const chunkSize = announced.data.chunkSize || CHUNK_SIZE;
  let offset = 0;
  let resyncs = 0;
  while (offset < bytes.byteLength) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    const sent = await call("PATCH", `/uploads/${fileId}`, {
      bytes: chunk,
      headers: { "Upload-Offset": String(offset) },
    });
    if (sent.ok) {
      offset += chunk.byteLength;
      resyncs = 0;
      onProgress(offset / bytes.byteLength);
      continue;
    }
    if (sent.code !== "UPLOAD_OFFSET_MISMATCH" || resyncs >= MAX_RESYNCS) return sent;
    resyncs += 1;
    const head = await call("HEAD", `/uploads/${fileId}`);
    if (!head.ok) return head;
    offset = Number(head.headers.get("upload-offset") ?? "0");
  }
  const completed = await call("POST", `/uploads/${fileId}/complete`);
  return completed.ok ? { ok: true, fileId } : completed;
}
