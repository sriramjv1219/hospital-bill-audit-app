import "server-only";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { Result } from "@/contracts/types/errors";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import type { FileCredential, TestSetConfig } from "@/units/test-set-quality/config";
import { bucketOf } from "@/units/test-set-quality/files/keys";
import {
  NO_PROGRESS_LIMIT_MS,
  NoProgress,
  collect,
  hashing,
  withProgressLimit,
  type ByteRange,
  type ListedObject,
  type ObjectStore,
  type PutBody,
  type PutOptions,
} from "@/units/test-set-quality/files/objectStore";

/*
 * The S3-compatible file area (code-generation Step 12; infrastructure-specification "Bucket
 * settings"). One client per credential, built only by that credential's client file. Path-style
 * addressing so the emulator in the automatic checks works; HTTPS only outside tests. Every call has
 * the 5 s no-progress limit; no store error text ever leaves this file.
 */

/** Where the two buckets are. */
export interface S3Location {
  readonly endpoint: string;
  readonly region: string;
  readonly pagesBucket: string;
  readonly workingBucket: string;
}

/** Builds the S3 client of one credential, refusing a plain-HTTP endpoint outside tests (NFR7.1). */
export function s3ClientFor(
  location: S3Location,
  credential: FileCredential,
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
      requestHandler: {
        connectionTimeout: NO_PROGRESS_LIMIT_MS,
        requestTimeout: NO_PROGRESS_LIMIT_MS,
      },
    }),
  );
}

/** The bucket location from the configuration. */
export function s3LocationOf(config: Pick<TestSetConfig, "s3">): Result<S3Location> {
  if (!config.s3) return fail("VALIDATION_FAILED", "no S3 file area is configured");
  return ok(config.s3);
}

const isMissing = (error: unknown) => {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === "NoSuchKey" || e?.name === "NotFound" || e?.$metadata?.httpStatusCode === 404;
};

async function* bodyChunks(body: unknown): AsyncGenerator<Uint8Array> {
  for await (const chunk of body as AsyncIterable<Uint8Array | string>) {
    yield typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
  }
}

/** The file area as one S3 credential sees it. */
export class S3ObjectStore implements ObjectStore {
  constructor(
    private readonly client: S3Client,
    private readonly location: S3Location,
  ) {}

  private bucket(key: string): string {
    return bucketOf(key) === "pages" ? this.location.pagesBucket : this.location.workingBucket;
  }

  async put(
    key: string,
    body: PutBody,
    options: PutOptions = {},
  ): Promise<Result<{ sha256: string; sizeBytes: number }>> {
    const sink = { hash: createHash("sha256"), size: 0 };
    const size = body instanceof Uint8Array ? body.byteLength : body.sizeBytes;
    // A source that fails part-way (a stall, or a build that stops) aborts the request at once,
    // rather than leaving the server waiting for the promised length. The failure is kept here and
    // never travels through the SDK's own streams, where it would surface as an unhandled error.
    const abort = new AbortController();
    let sourceFailure: unknown;
    async function* guarded(): AsyncGenerator<Uint8Array> {
      try {
        yield* hashing(body, sink, options.onChunk);
      } catch (error) {
        sourceFailure = error;
        abort.abort();
      }
    }
    const source = Readable.from(guarded());
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket(key),
          Key: key,
          Body: source,
          ContentLength: size,
          ContentType: options.contentType ?? "application/octet-stream",
        }),
        { abortSignal: abort.signal },
      );
    } catch (error) {
      if (error instanceof NoProgress || sourceFailure instanceof NoProgress)
        return fail("STORE_UNAVAILABLE", "upload made no progress");
      return fail("STORE_UNAVAILABLE", "file area unavailable");
    }
    if (sourceFailure !== undefined) return fail("STORE_UNAVAILABLE", "the upload's source failed");
    if (sink.size !== size) return fail("VALIDATION_FAILED", "stream length does not match");
    return ok({ sha256: sink.hash.digest("hex"), sizeBytes: sink.size });
  }

  async get(key: string, range?: ByteRange): Promise<Result<AsyncIterable<Uint8Array>>> {
    try {
      const answer = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket(key),
          Key: key,
          ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}),
        }),
      );
      if (!answer.Body) return fail("STORE_UNAVAILABLE", "file area answered no body");
      return ok(withProgressLimit(bodyChunks(answer.Body)));
    } catch (error) {
      if (isMissing(error)) return fail("NOT_FOUND", "no such object");
      return fail("STORE_UNAVAILABLE", "file area unavailable");
    }
  }

  async getBytes(key: string, maxBytes: number): Promise<Result<Uint8Array>> {
    const stream = await this.get(key);
    if (!stream.ok) return stream;
    try {
      const bytes = await collect(stream.value, maxBytes);
      if (bytes === undefined) return fail("VALIDATION_FAILED", "object too large");
      return ok(bytes);
    } catch {
      return fail("STORE_UNAVAILABLE", "file area unavailable");
    }
  }

  async exists(key: string): Promise<Result<boolean>> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket(key), Key: key }));
      return ok(true);
    } catch (error) {
      if (isMissing(error)) return ok(false);
      return fail("STORE_UNAVAILABLE", "file area unavailable");
    }
  }

  async delete(key: string): Promise<Result<void>> {
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket(key), Key: key }));
      return okVoid();
    } catch (error) {
      if (isMissing(error)) return okVoid();
      return fail("STORE_UNAVAILABLE", "file area unavailable");
    }
  }

  async list(prefix: string): Promise<Result<string[]>> {
    const keys: string[] = [];
    let token: string | undefined;
    try {
      do {
        const page = await this.client.send(
          new ListObjectsV2Command({
            Bucket: this.bucket(prefix),
            Prefix: prefix,
            ...(token ? { ContinuationToken: token } : {}),
          }),
        );
        for (const item of page.Contents ?? []) if (item.Key) keys.push(item.Key);
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return ok(keys.sort());
    } catch {
      return fail("STORE_UNAVAILABLE", "file area unavailable");
    }
  }

  async listObjects(prefix: string): Promise<Result<ListedObject[]>> {
    const objects: ListedObject[] = [];
    let token: string | undefined;
    try {
      do {
        const page = await this.client.send(
          new ListObjectsV2Command({
            Bucket: this.bucket(prefix),
            Prefix: prefix,
            ...(token ? { ContinuationToken: token } : {}),
          }),
        );
        for (const item of page.Contents ?? []) {
          if (!item.Key) continue;
          // An object with no time is treated as just written, so the 1-hour grace keeps it.
          const at = item.LastModified ?? new Date();
          objects.push({ key: item.Key, lastModified: at.toISOString() });
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return ok(objects.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)));
    } catch {
      return fail("STORE_UNAVAILABLE", "file area unavailable");
    }
  }
}
