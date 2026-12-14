import "server-only";
import { createHash } from "node:crypto";
import type { Result } from "@/contracts/types/errors";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { bucketOf, isTestSetKey, type Bucket } from "@/units/test-set-quality/files/keys";
import {
  NoProgress,
  collect,
  hashing,
  withProgressLimit,
  type ByteRange,
  type ListedObject,
  type ObjectStore,
  type PutBody,
  type PutOptions,
  type UsageSource,
} from "@/units/test-set-quality/files/objectStore";

/*
 * The in-memory file area (code-generation Step 12; Q12 A): the container's file area until a hosted
 * one is chosen, and the file area of the unit tests. Synthetic data only. The pages bucket keeps
 * old versions, as the real one does (the recovery point, reliability-design section 8): an
 * overwrite or a delete leaves the previous bytes as an old version that no runtime view can read,
 * only {@link InMemoryObjectStore.restoreView}. The working bucket keeps nothing once deleted.
 */

interface Version {
  readonly bytes: Uint8Array | undefined;
}

/** What the fault hook can make an operation do. */
export type FileFault = "unavailable" | undefined;

/** Options of the in-memory file area. */
export interface InMemoryObjectStoreOptions {
  readonly fault?: (operation: string, key: string) => FileFault;
  /** The no-progress limit for streamed bodies (tests shorten it). */
  readonly noProgressMs?: number;
  /** The clock of last-modified times (tests pass their fake clock). */
  readonly now?: () => number;
}

/** The in-memory file area: both buckets, with versioning on the pages bucket. */
export class InMemoryObjectStore implements ObjectStore, UsageSource {
  private readonly current = new Map<string, Uint8Array>();
  private readonly history = new Map<string, Version[]>();
  private readonly modified = new Map<string, number>();

  constructor(private readonly options: InMemoryObjectStoreOptions = {}) {}

  private faulty(operation: string, key: string): boolean {
    return this.options.fault?.(operation, key) === "unavailable";
  }

  private keepOld(key: string): void {
    if (bucketOf(key) !== "pages") return;
    const bytes = this.current.get(key);
    if (bytes === undefined) return;
    const list = this.history.get(key) ?? [];
    list.push({ bytes });
    this.history.set(key, list);
  }

  async put(
    key: string,
    body: PutBody,
    options: PutOptions = {},
  ): Promise<Result<{ sha256: string; sizeBytes: number }>> {
    if (this.faulty("put", key)) return fail("STORE_UNAVAILABLE", "file area unavailable");
    const sink = { hash: createHash("sha256"), size: 0 };
    const limited: PutBody =
      body instanceof Uint8Array
        ? body
        : {
            stream: withProgressLimit(body.stream, this.options.noProgressMs),
            sizeBytes: body.sizeBytes,
          };
    let bytes: Uint8Array | undefined;
    try {
      bytes = await collect(hashing(limited, sink, options.onChunk), 2 ** 31);
    } catch (error) {
      if (error instanceof NoProgress) return fail("STORE_UNAVAILABLE", "upload made no progress");
      throw error;
    }
    if (bytes === undefined) return fail("VALIDATION_FAILED", "object too large");
    if (!(body instanceof Uint8Array) && bytes.byteLength !== body.sizeBytes) {
      return fail("VALIDATION_FAILED", "stream length does not match");
    }
    this.keepOld(key);
    this.current.set(key, bytes);
    this.touch(key);
    return ok({ sha256: sink.hash.digest("hex"), sizeBytes: sink.size });
  }

  async get(key: string, range?: ByteRange): Promise<Result<AsyncIterable<Uint8Array>>> {
    if (this.faulty("get", key)) return fail("STORE_UNAVAILABLE", "file area unavailable");
    const bytes = this.current.get(key);
    if (bytes === undefined) return fail("NOT_FOUND", "no such object");
    const slice = range ? bytes.slice(range.start, range.end + 1) : bytes.slice();
    return ok(
      (async function* () {
        yield slice;
      })(),
    );
  }

  async getBytes(key: string, maxBytes: number): Promise<Result<Uint8Array>> {
    if (this.faulty("get", key)) return fail("STORE_UNAVAILABLE", "file area unavailable");
    const bytes = this.current.get(key);
    if (bytes === undefined) return fail("NOT_FOUND", "no such object");
    if (bytes.byteLength > maxBytes) return fail("VALIDATION_FAILED", "object too large");
    return ok(bytes.slice());
  }

  async exists(key: string): Promise<Result<boolean>> {
    if (this.faulty("exists", key)) return fail("STORE_UNAVAILABLE", "file area unavailable");
    return ok(this.current.has(key));
  }

  async delete(key: string): Promise<Result<void>> {
    if (this.faulty("delete", key)) return fail("STORE_UNAVAILABLE", "file area unavailable");
    this.keepOld(key);
    this.current.delete(key);
    this.modified.delete(key);
    return okVoid();
  }

  async list(prefix: string): Promise<Result<string[]>> {
    if (this.faulty("list", prefix)) return fail("STORE_UNAVAILABLE", "file area unavailable");
    return ok([...this.current.keys()].filter((k) => k.startsWith(prefix)).sort());
  }

  async listObjects(prefix: string): Promise<Result<ListedObject[]>> {
    if (this.faulty("list", prefix)) return fail("STORE_UNAVAILABLE", "file area unavailable");
    return ok(
      [...this.current.keys()]
        .filter((k) => k.startsWith(prefix))
        .sort()
        .map((key) => ({
          key,
          lastModified: new Date(this.modified.get(key) ?? 0).toISOString(),
        })),
    );
  }

  private touch(key: string): void {
    this.modified.set(key, (this.options.now ?? Date.now)());
  }

  async usedBytes(bucket: Bucket): Promise<Result<number>> {
    if (this.faulty("usage", bucket)) return fail("STORE_UNAVAILABLE", "file area unavailable");
    let total = 0;
    for (const [key, bytes] of this.current)
      if (bucketOf(key) === bucket) total += bytes.byteLength;
    return ok(total);
  }

  /**
   * Puts a fixed object in place at once, as the provisioning step puts `health/probe` (the
   * skeleton container); refuses a key outside the fixed forms.
   */
  seed(key: string, bytes: Uint8Array): void {
    if (!isTestSetKey(key)) throw new RangeError("not a test-set key");
    this.current.set(key, bytes.slice());
    this.touch(key);
  }

  /** Every current key (tests and the log scan). */
  keys(): string[] {
    return [...this.current.keys()].sort();
  }

  /**
   * The restore-only view (reliability-design section 8): it lists and reads old versions of the
   * pages bucket and nothing else. No runtime credential has it.
   */
  restoreView(): { oldVersions(key: string): readonly Uint8Array[] } {
    return {
      oldVersions: (key) =>
        (this.history.get(key) ?? []).flatMap((v) => (v.bytes ? [v.bytes.slice()] : [])),
    };
  }
}
