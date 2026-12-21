// The temporary file store port (code-generation Step 11; security-design section 1; reliability-
// design sections 6 and 8; R-08). Bytes only: no record field. The web credential cannot list, so
// a read of an absent key answers `absent` whether the store says 404 or 403, and a delete of an
// absent key is a success.
import "@/units/document-intake/boundary";
import { createHash } from "node:crypto";
import type { Result } from "@/contracts/types/errors";

/** The answer of a read: the bytes, or `absent`. */
export type ReadAnswer<T> = { readonly found: true; readonly value: T } | { readonly found: false };

/** An inclusive byte range, as an HTTP Range header names it. */
export interface ByteRange {
  readonly start: number;
  readonly end: number;
}

/** What a streamed write answers: the bytes written and their SHA-256. */
export interface WriteAnswer {
  readonly sizeBytes: number;
  readonly sha256: string;
}

/** One stored object as a listing answers it: its key, size and when it was stored. */
export interface StoredObject {
  readonly key: string;
  readonly sizeBytes: number;
  /** When the object was last written, in milliseconds since the epoch (the store's own time). */
  readonly storedAt: number;
}

/** The most keys one delete call sends (the S3 batch limit). */
export const DELETE_BATCH = 1_000;

/** The temporary file store. */
export interface ByteStore {
  /** Writes one chunk object (reliability-design section 6 step 2). */
  putChunk(key: string, bytes: Uint8Array): Promise<Result<void>>;
  /**
   * Joins the chunks into the original, streamed, hashing as it goes: never more than one chunk
   * in memory (performance-design section 3). A missing chunk answers VALIDATION_FAILED.
   */
  joinChunks(
    chunkKeys: readonly string[],
    originalKey: string,
    sizeBytes: number,
  ): Promise<Result<WriteAnswer>>;
  /** Writes a stream of exactly `sizeBytes` bytes, hashing it; a short or long stream fails. */
  putStream(
    key: string,
    source: AsyncIterable<Uint8Array>,
    sizeBytes: number,
  ): Promise<Result<WriteAnswer>>;
  /** Reads a key as a stream, or a range of it. */
  getStream(key: string, range?: ByteRange): Promise<Result<ReadAnswer<AsyncIterable<Uint8Array>>>>;
  /** Reads a whole key of at most `maxBytes`; more is refused. */
  getBytes(key: string, maxBytes: number): Promise<Result<ReadAnswer<Uint8Array>>>;
  /** Deletes keys in batches of at most 1,000; an absent key is already deleted. */
  deleteKeys(keys: readonly string[]): Promise<Result<{ deleted: number }>>;
  /** Lists the keys under a prefix (the worker credential only). */
  list(prefix: string): Promise<Result<string[]>>;
  /**
   * Lists the objects under a prefix with their size and stored time (the worker credential only):
   * the clean-up job's keys with no record, bytes held and the oldest byte's age (W16).
   */
  listObjects(prefix: string): Promise<Result<StoredObject[]>>;
}

/** Splits `keys` into batches of at most {@link DELETE_BATCH}. */
export function batches<T>(keys: readonly T[], size = DELETE_BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < keys.length; i += size) out.push(keys.slice(i, i + size));
  return out;
}

/**
 * Passes a stream through, hashing and counting it, and fails as soon as it runs past `sizeBytes`.
 * The caller checks the final count against `sizeBytes`.
 */
export async function* hashed(
  source: AsyncIterable<Uint8Array>,
  sink: { hash: ReturnType<typeof createHash>; size: number },
  sizeBytes: number,
): AsyncGenerator<Uint8Array> {
  for await (const chunk of source) {
    sink.size += chunk.byteLength;
    if (sink.size > sizeBytes) throw new RangeError("stream runs past its announced size");
    sink.hash.update(chunk);
    yield chunk;
  }
}

/** A new hashing sink. */
export function newSink(): { hash: ReturnType<typeof createHash>; size: number } {
  return { hash: createHash("sha256"), size: 0 };
}
