import "server-only";
import { Readable } from "node:stream";
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { Result } from "@/contracts/types/errors";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import type { IntakeConfig, IntakeFileCredential } from "@/units/document-intake/config";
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

/*
 * The S3-compatible temporary file store (code-generation Step 11; infrastructure-specification
 * "Bucket settings"; R-08). One client per credential, built only by that credential's client
 * file. Path-style addressing, HTTPS only outside tests, one attempt per call. Reads and writes
 * stream: the join reads one chunk at a time into the original while hashing (performance-design
 * section 3). No store error text leaves this file.
 */

/** Where the intake bucket is. */
export interface IntakeS3Location {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
}

/** A call that makes no progress for this long fails (performance-design section 1). */
export const S3_CALL_LIMIT_MS = 5_000;

/** Builds the S3 client of one credential, refusing a plain-HTTP endpoint outside tests (NFR7.1). */
export function intakeS3Client(
  location: IntakeS3Location,
  credential: IntakeFileCredential,
  options: { readonly allowPlainEndpoint?: boolean } = {},
): Result<S3Client> {
  let url: URL;
  try {
    url = new URL(location.endpoint);
  } catch {
    return fail("VALIDATION_FAILED", "the S3 endpoint is not a URL");
  }
  if (url.protocol !== "https:" && !(options.allowPlainEndpoint && url.protocol === "http:")) {
    return fail("VALIDATION_FAILED", "the S3 endpoint must use HTTPS");
  }
  return ok(
    new S3Client({
      endpoint: location.endpoint,
      region: location.region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: credential.accessKeyId,
        secretAccessKey: credential.secretAccessKey,
      },
      maxAttempts: 1,
      requestHandler: { connectionTimeout: S3_CALL_LIMIT_MS, requestTimeout: S3_CALL_LIMIT_MS },
    }),
  );
}

/** The bucket location from the configuration. */
export function intakeS3LocationOf(config: Pick<IntakeConfig, "s3">): Result<IntakeS3Location> {
  if (!config.s3) return fail("VALIDATION_FAILED", "no intake bucket is configured");
  return ok(config.s3);
}

function status(error: unknown): number | undefined {
  return (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
}

/** Absent on 404, and on 403 because the web credential cannot list (R-08). */
function isAbsent(error: unknown): boolean {
  const name = (error as { name?: string })?.name;
  const code = status(error);
  return (
    name === "NoSuchKey" ||
    name === "NotFound" ||
    name === "AccessDenied" ||
    code === 404 ||
    code === 403
  );
}

async function* bodyChunks(body: unknown): AsyncGenerator<Uint8Array> {
  for await (const chunk of body as AsyncIterable<Uint8Array | string>) {
    yield typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
  }
}

/** The intake bucket as one credential sees it. */
export class S3ByteStore implements ByteStore {
  constructor(
    private readonly client: S3Client,
    private readonly location: IntakeS3Location,
  ) {}

  async putChunk(key: string, bytes: Uint8Array): Promise<Result<void>> {
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.location.bucket,
          Key: key,
          Body: bytes,
          ContentLength: bytes.byteLength,
          ContentType: "application/octet-stream",
        }),
      );
      return okVoid();
    } catch {
      return fail("STORE_UNAVAILABLE", "file area unavailable");
    }
  }

  async joinChunks(
    chunkKeys: readonly string[],
    originalKey: string,
    sizeBytes: number,
  ): Promise<Result<WriteAnswer>> {
    let missing = false;
    const read = (key: string) => this.getStream(key);
    async function* chunks(): AsyncGenerator<Uint8Array> {
      for (const key of chunkKeys) {
        const got = await read(key);
        if (!got.ok) throw new Error("chunk read failed");
        if (!got.value.found) {
          missing = true;
          throw new Error("chunk missing");
        }
        yield* got.value.value;
      }
    }
    const joined = await this.putStream(originalKey, chunks(), sizeBytes);
    if (missing) return fail("VALIDATION_FAILED", "a chunk is missing");
    return joined;
  }

  async putStream(
    key: string,
    source: AsyncIterable<Uint8Array>,
    sizeBytes: number,
  ): Promise<Result<WriteAnswer>> {
    const sink = newSink();
    const abort = new AbortController();
    let sourceFailure = false;
    async function* guarded(): AsyncGenerator<Uint8Array> {
      try {
        yield* hashed(source, sink, sizeBytes);
        if (sink.size !== sizeBytes) throw new RangeError("stream ended before its announced size");
      } catch {
        sourceFailure = true;
        abort.abort();
      }
    }
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.location.bucket,
          Key: key,
          Body: Readable.from(guarded()),
          ContentLength: sizeBytes,
          ContentType: "application/octet-stream",
        }),
        { abortSignal: abort.signal },
      );
    } catch {
      if (sourceFailure) return fail("VALIDATION_FAILED", "stream did not match its size");
      return fail("STORE_UNAVAILABLE", "file area unavailable");
    }
    if (sourceFailure || sink.size !== sizeBytes) {
      await this.deleteKeys([key]);
      return fail("VALIDATION_FAILED", "stream did not match its size");
    }
    return ok({ sizeBytes: sink.size, sha256: sink.hash.digest("hex") });
  }

  async getStream(
    key: string,
    range?: ByteRange,
  ): Promise<Result<ReadAnswer<AsyncIterable<Uint8Array>>>> {
    try {
      const got = await this.client.send(
        new GetObjectCommand({
          Bucket: this.location.bucket,
          Key: key,
          ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}),
        }),
      );
      if (!got.Body) return ok({ found: false });
      return ok({ found: true, value: bodyChunks(got.Body) });
    } catch (error) {
      if (isAbsent(error)) return ok({ found: false });
      return fail("STORE_UNAVAILABLE", "file area unavailable");
    }
  }

  async getBytes(key: string, maxBytes: number): Promise<Result<ReadAnswer<Uint8Array>>> {
    const got = await this.getStream(key);
    if (!got.ok || !got.value.found) return got as Result<ReadAnswer<Uint8Array>>;
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
      for await (const chunk of got.value.value) {
        size += chunk.byteLength;
        if (size > maxBytes) return fail("VALIDATION_FAILED", "object is over its bound");
        parts.push(chunk);
      }
    } catch {
      return fail("STORE_UNAVAILABLE", "file area unavailable");
    }
    const out = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.byteLength;
    }
    return ok({ found: true, value: out });
  }

  async deleteKeys(keys: readonly string[]): Promise<Result<{ deleted: number }>> {
    let deleted = 0;
    for (const batch of batches(keys)) {
      try {
        const answer = await this.client.send(
          new DeleteObjectsCommand({
            Bucket: this.location.bucket,
            Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
          }),
        );
        if ((answer.Errors ?? []).length > 0) return fail("STORE_UNAVAILABLE", "a delete failed");
        deleted += batch.length;
      } catch {
        return fail("STORE_UNAVAILABLE", "file area unavailable");
      }
    }
    return ok({ deleted });
  }

  async list(prefix: string): Promise<Result<string[]>> {
    const keys: string[] = [];
    let token: string | undefined;
    try {
      do {
        const page = await this.client.send(
          new ListObjectsV2Command({
            Bucket: this.location.bucket,
            Prefix: prefix,
            ContinuationToken: token,
          }),
        );
        for (const item of page.Contents ?? []) if (item.Key) keys.push(item.Key);
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
    } catch {
      return fail("STORE_UNAVAILABLE", "file area unavailable");
    }
    return ok(keys.sort());
  }

  async listObjects(prefix: string): Promise<Result<StoredObject[]>> {
    const objects: StoredObject[] = [];
    let token: string | undefined;
    try {
      do {
        const page = await this.client.send(
          new ListObjectsV2Command({
            Bucket: this.location.bucket,
            Prefix: prefix,
            ContinuationToken: token,
          }),
        );
        for (const item of page.Contents ?? []) {
          if (!item.Key) continue;
          objects.push({
            key: item.Key,
            sizeBytes: item.Size ?? 0,
            storedAt: item.LastModified?.getTime() ?? 0,
          });
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
    } catch {
      return fail("STORE_UNAVAILABLE", "file area unavailable");
    }
    return ok(objects.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)));
  }
}
