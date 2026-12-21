// The S3 adapter against a fake S3 client (code-generation Step 12): streamed writes with their
// hash, absent reads on 404 and 403 (R-08), batched deletes, paginated listing, and the credential
// clients' refusals. The real server's behaviour is tested in tests/db/document-intake/. Synthetic
// bytes only.
import { createHash } from "node:crypto";
import type { S3Client } from "@aws-sdk/client-s3";
import {
  intakeS3Client,
  intakeS3LocationOf,
  S3ByteStore,
} from "@/units/document-intake/files/s3/s3ByteStore";
import { createWebByteStore } from "@/units/document-intake/files/s3/webClient";
import { createWorkerByteStore } from "@/units/document-intake/files/s3/workerClient";

const LOCATION = {
  endpoint: "https://s3.example.invalid",
  region: "ap-south-1",
  bucket: "intake-test",
};
const CREDENTIAL = { accessKeyId: "AKIDSYNTHETIC", secretAccessKey: "synthetic-secret" };

type Command = { constructor: { name: string }; input: Record<string, unknown> };

/** A fake S3 bucket answering the five commands the adapter sends. */
class FakeS3 {
  readonly objects = new Map<string, Uint8Array>();
  readonly sent: string[] = [];
  failNext?: unknown;
  deleteErrors = false;
  pageSize = 1000;

  async send(command: Command, options?: { abortSignal?: AbortSignal }): Promise<unknown> {
    const name = command.constructor.name;
    this.sent.push(name);
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = undefined;
      throw error;
    }
    const input = command.input;
    switch (name) {
      case "PutObjectCommand": {
        const parts: Uint8Array[] = [];
        const body = input.Body as Uint8Array | AsyncIterable<Uint8Array>;
        if (body instanceof Uint8Array) parts.push(body);
        else {
          for await (const c of body) {
            if (options?.abortSignal?.aborted) throw new Error("aborted");
            parts.push(new Uint8Array(c));
          }
        }
        if (options?.abortSignal?.aborted) throw new Error("aborted");
        const all = Buffer.concat(parts);
        if (all.byteLength !== input.ContentLength) throw new Error("length mismatch");
        this.objects.set(input.Key as string, new Uint8Array(all));
        return {};
      }
      case "GetObjectCommand": {
        const found = this.objects.get(input.Key as string);
        if (!found)
          throw Object.assign(new Error("missing"), {
            name: "NoSuchKey",
            $metadata: { httpStatusCode: 404 },
          });
        const range = input.Range as string | undefined;
        let slice = found;
        if (range) {
          const [, a, b] = /bytes=(\d+)-(\d+)/.exec(range)!;
          slice = found.subarray(Number(a), Number(b) + 1);
        }
        return {
          Body: (async function* () {
            yield slice.subarray(0, Math.ceil(slice.length / 2));
            yield slice.subarray(Math.ceil(slice.length / 2));
          })(),
        };
      }
      case "DeleteObjectsCommand": {
        const objects = (input.Delete as { Objects: { Key: string }[] }).Objects;
        for (const o of objects) this.objects.delete(o.Key);
        return this.deleteErrors ? { Errors: [{ Key: objects[0].Key }] } : {};
      }
      case "ListObjectsV2Command": {
        const keys = [...this.objects.keys()]
          .filter((k) => k.startsWith(input.Prefix as string))
          .sort();
        const start = Number(input.ContinuationToken ?? 0);
        const page = keys.slice(start, start + this.pageSize);
        const next = start + this.pageSize;
        return {
          Contents: page.map((Key) => ({ Key })),
          IsTruncated: next < keys.length,
          NextContinuationToken: String(next),
        };
      }
      default:
        throw new Error(`unexpected ${name}`);
    }
  }
}

function setUp() {
  const fake = new FakeS3();
  const store = new S3ByteStore(fake as unknown as S3Client, LOCATION);
  return { fake, store };
}

async function* of(...parts: Uint8Array[]) {
  yield* parts;
}

describe("S3 byte store (fake S3)", () => {
  it("puts a chunk and joins chunks into the original, streamed, with its hash", async () => {
    const { fake, store } = setUp();
    await store.putChunk("intake/c/0", new Uint8Array(6).fill(1));
    await store.putChunk("intake/c/1", new Uint8Array(4).fill(2));
    const joined = await store.joinChunks(["intake/c/0", "intake/c/1"], "intake/o", 10);
    const expected = createHash("sha256")
      .update(Uint8Array.from([1, 1, 1, 1, 1, 1, 2, 2, 2, 2]))
      .digest("hex");
    expect(joined).toEqual({ ok: true, value: { sizeBytes: 10, sha256: expected } });
    expect(fake.objects.get("intake/o")?.byteLength).toBe(10);
  });

  it("refuses a join with a missing chunk", async () => {
    const { store } = setUp();
    await store.putChunk("intake/c/0", new Uint8Array(6));
    const joined = await store.joinChunks(["intake/c/0", "intake/c/1"], "intake/o", 10);
    expect(joined.ok ? "ok" : joined.error.code).toBe("VALIDATION_FAILED");
  });

  it("refuses a stream shorter or longer than its size, and deletes what it wrote", async () => {
    const { fake, store } = setUp();
    const short = await store.putStream("intake/p1", of(new Uint8Array(3)), 5);
    const long = await store.putStream("intake/p2", of(new Uint8Array(3), new Uint8Array(3)), 5);
    expect([short.ok, long.ok]).toEqual([false, false]);
    expect(short.ok ? "" : short.error.code).toBe("VALIDATION_FAILED");
    expect(fake.objects.size).toBe(0);
  });

  it("answers STORE_UNAVAILABLE when the store fails, never its error text", async () => {
    const { fake, store } = setUp();
    fake.failNext = new Error("internal detail");
    const put = await store.putChunk("k", new Uint8Array(1));
    expect(put).toEqual({
      ok: false,
      error: { code: "STORE_UNAVAILABLE", reason: "file area unavailable" },
    });
    fake.failNext = new Error("x");
    expect((await store.putStream("k", of(new Uint8Array(1)), 1)).ok).toBe(false);
    fake.failNext = Object.assign(new Error("x"), { $metadata: { httpStatusCode: 500 } });
    expect((await store.getStream("k")).ok).toBe(false);
    fake.failNext = new Error("x");
    expect((await store.deleteKeys(["k"])).ok).toBe(false);
    fake.failNext = new Error("x");
    expect((await store.list("intake/")).ok).toBe(false);
  });

  it("answers absent on 404 and on 403 (the web credential cannot list, R-08)", async () => {
    const { fake, store } = setUp();
    expect(await store.getBytes("nope", 10)).toEqual({ ok: true, value: { found: false } });
    fake.failNext = Object.assign(new Error("denied"), {
      name: "AccessDenied",
      $metadata: { httpStatusCode: 403 },
    });
    expect(await store.getStream("nope")).toEqual({ ok: true, value: { found: false } });
  });

  it("reads whole objects within their bound, and ranges", async () => {
    const { store } = setUp();
    await store.putChunk("k", Uint8Array.from([1, 2, 3, 4, 5, 6]));
    const whole = await store.getBytes("k", 6);
    expect(whole.ok && whole.value.found && [...whole.value.value]).toEqual([1, 2, 3, 4, 5, 6]);
    const over = await store.getBytes("k", 5);
    expect(over.ok ? "ok" : over.error.code).toBe("VALIDATION_FAILED");
    const range = await store.getStream("k", { start: 2, end: 3 });
    const got: number[] = [];
    if (range.ok && range.value.found) for await (const c of range.value.value) got.push(...c);
    expect(got).toEqual([3, 4]);
  });

  it("deletes in batches of 1,000 and reports a batch with errors", async () => {
    const { fake, store } = setUp();
    const keys = Array.from({ length: 2500 }, (_, i) => `k${i}`);
    expect(await store.deleteKeys(keys)).toEqual({ ok: true, value: { deleted: 2500 } });
    expect(fake.sent.filter((n) => n === "DeleteObjectsCommand")).toHaveLength(3);
    fake.deleteErrors = true;
    expect((await store.deleteKeys(["a"])).ok).toBe(false);
  });

  it("lists every page of a prefix, sorted", async () => {
    const { fake, store } = setUp();
    fake.pageSize = 2;
    for (const k of ["intake/b", "intake/a", "intake/c", "other/x"])
      await store.putChunk(k, new Uint8Array(1));
    expect(await store.list("intake/")).toEqual({
      ok: true,
      value: ["intake/a", "intake/b", "intake/c"],
    });
  });
});

describe("S3 clients and their credentials (security-design section 1)", () => {
  it("refuses a plain-HTTP or malformed endpoint outside tests", () => {
    expect(intakeS3Client({ ...LOCATION, endpoint: "http://x" }, CREDENTIAL).ok).toBe(false);
    expect(intakeS3Client({ ...LOCATION, endpoint: "not a url" }, CREDENTIAL).ok).toBe(false);
    expect(
      intakeS3Client({ ...LOCATION, endpoint: "http://x" }, CREDENTIAL, {
        allowPlainEndpoint: true,
      }).ok,
    ).toBe(true);
    expect(intakeS3Client(LOCATION, CREDENTIAL).ok).toBe(true);
    expect(intakeS3LocationOf({}).ok).toBe(false);
  });

  it("builds the web store only in the web process with its credential", () => {
    const config = { process: "web" as const, s3: LOCATION, fileCredential: CREDENTIAL };
    expect(createWebByteStore(config).ok).toBe(true);
    expect(createWebByteStore({ ...config, process: "worker" }).ok).toBe(false);
    expect(createWebByteStore({ ...config, fileCredential: undefined }).ok).toBe(false);
    expect(createWebByteStore({ ...config, s3: undefined }).ok).toBe(false);
    expect(createWebByteStore({ ...config, s3: { ...LOCATION, endpoint: "http://x" } }).ok).toBe(
      false,
    );
  });

  it("builds the worker store only in the worker process with its credential", () => {
    const config = { process: "worker" as const, s3: LOCATION, fileCredential: CREDENTIAL };
    expect(createWorkerByteStore(config).ok).toBe(true);
    expect(createWorkerByteStore({ ...config, process: "web" }).ok).toBe(false);
    expect(createWorkerByteStore({ ...config, fileCredential: undefined }).ok).toBe(false);
    expect(createWorkerByteStore({ ...config, s3: undefined }).ok).toBe(false);
    expect(createWorkerByteStore({ ...config, s3: { ...LOCATION, endpoint: "ftp://x" } }).ok).toBe(
      false,
    );
  });
});
