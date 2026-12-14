import "server-only";
import { createHash } from "node:crypto";
import type { Result } from "@/contracts/types/errors";
import type { Bucket } from "@/units/test-set-quality/files/keys";

/*
 * The file-area port (code-generation Step 12; reliability-design section 1; NFR7.7, NFR8.6). Every
 * test-set file goes through it: a streamed put that computes the SHA-256 on the way, a ranged get, a
 * delete that counts a missing object as done, and a list by prefix that only the job credential
 * may use. A transfer that makes no progress for 5 s is cut off and answers `STORE_UNAVAILABLE`.
 */

/** The most a transfer may go without a byte (reliability-design section 1). */
export const NO_PROGRESS_LIMIT_MS = 5_000;

/** What a put stored. */
export interface PutResult {
  readonly sha256: string;
  readonly sizeBytes: number;
}

/** A body to store: bytes, or a stream of chunks with its total length. */
export type PutBody =
  Uint8Array | { readonly stream: AsyncIterable<Uint8Array>; readonly sizeBytes: number };

/** Options of a put. */
export interface PutOptions {
  /** Sees every chunk as it is written, for a check computed in the same pass (signature, PDF). */
  readonly onChunk?: (chunk: Uint8Array) => void;
  readonly contentType?: string;
}

/** An inclusive byte range. */
export interface ByteRange {
  readonly start: number;
  readonly end: number;
}

/** The test-set file area, as one credential sees it. */
export interface ObjectStore {
  put(key: string, body: PutBody, options?: PutOptions): Promise<Result<PutResult>>;
  get(key: string, range?: ByteRange): Promise<Result<AsyncIterable<Uint8Array>>>;
  /** Reads a whole object of at most `maxBytes` into memory. */
  getBytes(key: string, maxBytes: number): Promise<Result<Uint8Array>>;
  /** True when the object exists. */
  exists(key: string): Promise<Result<boolean>>;
  /** Deletes the current object; a missing one counts as done. */
  delete(key: string): Promise<Result<void>>;
  /** Keys under a prefix (job credential only). */
  list(prefix: string): Promise<Result<string[]>>;
  /** Keys under a prefix with their last-modified times, for the orphan sweep (job credential only). */
  listObjects(prefix: string): Promise<Result<ListedObject[]>>;
}

/** One listed object: its key and when it was last written (ISO 8601, UTC). */
export interface ListedObject {
  readonly key: string;
  readonly lastModified: string;
}

/** What the quota check reads: the bytes in use in a bucket. */
export interface UsageSource {
  usedBytes(bucket: Bucket): Promise<Result<number>>;
}

/** A stall: no byte arrived within the no-progress limit. */
export class NoProgress extends Error {
  constructor() {
    super("no progress");
    this.name = "NoProgress";
  }
}

/**
 * Passes a stream through, throwing {@link NoProgress} when no chunk arrives within `limitMs`
 * (the 5 s no-progress limit; a streamed transfer is limited by progress, not total time).
 */
export async function* withProgressLimit(
  source: AsyncIterable<Uint8Array>,
  limitMs: number = NO_PROGRESS_LIMIT_MS,
): AsyncGenerator<Uint8Array> {
  const iterator = source[Symbol.asyncIterator]();
  try {
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stalled = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new NoProgress()), limitMs);
      });
      let next: IteratorResult<Uint8Array>;
      try {
        next = await Promise.race([iterator.next(), stalled]);
      } finally {
        clearTimeout(timer);
      }
      if (next.done) return;
      yield next.value;
    }
  } finally {
    // Not awaited: a source stalled inside its own `next()` would never answer `return()`, and the
    // limit must end the call anyway. The source is told to stop and is left to the collector.
    void Promise.resolve(iterator.return?.()).catch(() => undefined);
  }
}

/** Streams `body` through a SHA-256 and the `onChunk` watcher, counting its bytes. */
export async function* hashing(
  body: PutBody,
  sink: { hash: ReturnType<typeof createHash>; size: number },
  onChunk?: (chunk: Uint8Array) => void,
): AsyncGenerator<Uint8Array> {
  const source: AsyncIterable<Uint8Array> =
    body instanceof Uint8Array
      ? (async function* () {
          yield body;
        })()
      : withProgressLimit(body.stream);
  for await (const chunk of source) {
    sink.hash.update(chunk);
    sink.size += chunk.byteLength;
    onChunk?.(chunk);
    yield chunk;
  }
}

/** Collects a stream into one buffer, refusing more than `maxBytes`. */
export async function collect(
  stream: AsyncIterable<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array | undefined> {
  const parts: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.byteLength;
    if (total > maxBytes) return undefined;
    parts.push(chunk);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}
