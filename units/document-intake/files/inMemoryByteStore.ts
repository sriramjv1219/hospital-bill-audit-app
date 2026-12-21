// The in-memory temporary file store (code-generation Step 11; Q2): the same behaviour as the S3
// adapter, for unit tests and the dev and E2E profile. `canList` and `canPut` stand for the
// credential's rights, so the role matrix can be tested without a server.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import {
  batches,
  hashed,
  newSink,
  type ByteRange,
  type ByteStore,
  type ReadAnswer,
  type StoredObject,
  type WriteAnswer,
} from "@/units/document-intake/files/byteStore";

/** What the in-memory store is built with. */
export interface InMemoryByteStoreOptions {
  readonly canList?: boolean;
  readonly canPut?: boolean;
  /** Shares objects with another view, as two credentials share one bucket. */
  readonly objects?: Map<string, Uint8Array>;
  /** Shares stored times with another view. */
  readonly storedAt?: Map<string, number>;
  /** The store's own clock for stored times (tests move it); default the system clock. */
  readonly now?: () => number;
}

/** The in-memory temporary file store. */
export class InMemoryByteStore implements ByteStore {
  readonly objects: Map<string, Uint8Array>;
  /** When each object was written, as the store's own clock read it. */
  readonly storedAt: Map<string, number>;
  private readonly now: () => number;
  private readonly canList: boolean;
  private readonly canPut: boolean;
  /** Delete calls made, with their batch sizes (tests). */
  readonly deleteCalls: number[] = [];

  constructor(options: InMemoryByteStoreOptions = {}) {
    this.objects = options.objects ?? new Map();
    this.storedAt = options.storedAt ?? new Map();
    this.now = options.now ?? Date.now;
    this.canList = options.canList ?? true;
    this.canPut = options.canPut ?? true;
  }

  /** Another credential's view of the same objects. */
  view(options: Omit<InMemoryByteStoreOptions, "objects">): InMemoryByteStore {
    return new InMemoryByteStore({
      now: this.now,
      ...options,
      objects: this.objects,
      storedAt: this.storedAt,
    });
  }

  async putChunk(key: string, bytes: Uint8Array): Promise<Result<void>> {
    if (!this.canPut) return fail("STORE_UNAVAILABLE", "file area unavailable");
    this.set(key, bytes.slice());
    return okVoid();
  }

  async joinChunks(
    chunkKeys: readonly string[],
    originalKey: string,
    sizeBytes: number,
  ): Promise<Result<WriteAnswer>> {
    const objects = this.objects;
    for (const key of chunkKeys) {
      if (!objects.has(key)) return fail("VALIDATION_FAILED", "a chunk is missing");
    }
    async function* chunks(): AsyncGenerator<Uint8Array> {
      for (const key of chunkKeys) yield objects.get(key)!;
    }
    return this.putStream(originalKey, chunks(), sizeBytes);
  }

  async putStream(
    key: string,
    source: AsyncIterable<Uint8Array>,
    sizeBytes: number,
  ): Promise<Result<WriteAnswer>> {
    if (!this.canPut) return fail("STORE_UNAVAILABLE", "file area unavailable");
    const sink = newSink();
    const parts: Uint8Array[] = [];
    try {
      for await (const chunk of hashed(source, sink, sizeBytes)) parts.push(chunk.slice());
    } catch {
      return fail("VALIDATION_FAILED", "stream did not match its size");
    }
    if (sink.size !== sizeBytes) return fail("VALIDATION_FAILED", "stream did not match its size");
    const out = new Uint8Array(sink.size);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.byteLength;
    }
    this.set(key, out);
    return ok({ sizeBytes: sink.size, sha256: sink.hash.digest("hex") });
  }

  async getStream(
    key: string,
    range?: ByteRange,
  ): Promise<Result<ReadAnswer<AsyncIterable<Uint8Array>>>> {
    const bytes = this.objects.get(key);
    if (!bytes) return ok({ found: false });
    const slice = range ? bytes.subarray(range.start, range.end + 1) : bytes;
    async function* one(): AsyncGenerator<Uint8Array> {
      yield slice.slice();
    }
    return ok({ found: true, value: one() });
  }

  async getBytes(key: string, maxBytes: number): Promise<Result<ReadAnswer<Uint8Array>>> {
    const bytes = this.objects.get(key);
    if (!bytes) return ok({ found: false });
    if (bytes.byteLength > maxBytes) return fail("VALIDATION_FAILED", "object is over its bound");
    return ok({ found: true, value: bytes.slice() });
  }

  async deleteKeys(keys: readonly string[]): Promise<Result<{ deleted: number }>> {
    let deleted = 0;
    for (const batch of batches(keys)) {
      this.deleteCalls.push(batch.length);
      for (const key of batch) {
        this.storedAt.delete(key);
        if (this.objects.delete(key)) deleted += 1;
      }
    }
    return ok({ deleted });
  }

  async list(prefix: string): Promise<Result<string[]>> {
    if (!this.canList) return fail("STORE_UNAVAILABLE", "file area unavailable");
    return ok([...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort());
  }

  async listObjects(prefix: string): Promise<Result<StoredObject[]>> {
    if (!this.canList) return fail("STORE_UNAVAILABLE", "file area unavailable");
    const keys = [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    return ok(
      keys.map((key) => ({
        key,
        sizeBytes: this.objects.get(key)!.byteLength,
        storedAt: this.storedAt.get(key) ?? 0,
      })),
    );
  }

  /** Moves an object's stored time back by `ms` (tests of the 24-hour rule). */
  backdate(key: string, ms: number): void {
    const at = this.storedAt.get(key);
    if (at !== undefined) this.storedAt.set(key, at - ms);
  }

  private set(key: string, bytes: Uint8Array): void {
    this.objects.set(key, bytes);
    this.storedAt.set(key, this.now());
  }
}
