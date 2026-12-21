// Byte store tests against the in-memory adapter (code-generation Step 12): key bounds in use, the
// streamed join with its hash, absent reads, and batched deletes. Synthetic bytes only.
import { createHash } from "node:crypto";
import type { FileId, SessionId } from "@/contracts/types/ids";
import { batches, DELETE_BATCH, hashed, newSink } from "@/units/document-intake/files/byteStore";
import { InMemoryByteStore } from "@/units/document-intake/files/inMemoryByteStore";
import { allKeysOf, chunkKeys, originalKey, partKey } from "@/units/document-intake/files/keys";

const S = `ses_${"A".repeat(22)}` as SessionId;
const F = `fil_${"B".repeat(22)}` as FileId;
const bytes = (n: number, fill: number) => new Uint8Array(n).fill(fill);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

async function drain(source: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const p of source) parts.push(p);
  return Uint8Array.from(parts.flatMap((p) => [...p]));
}

describe("in-memory byte store", () => {
  it("joins the chunks into the original in order and answers its size and SHA-256", async () => {
    const store = new InMemoryByteStore();
    const keys = chunkKeys(S, F, 3);
    const chunks = [bytes(5, 1), bytes(5, 2), bytes(3, 3)];
    for (let i = 0; i < 3; i += 1) await store.putChunk(keys[i], chunks[i]);
    const whole = Uint8Array.from(chunks.flatMap((c) => [...c]));
    const joined = await store.joinChunks(keys, originalKey(S, F), 13);
    expect(joined).toEqual({ ok: true, value: { sizeBytes: 13, sha256: sha(whole) } });
    const read = await store.getBytes(originalKey(S, F), 100);
    expect(read.ok && read.value.found && read.value.value).toEqual(whole);
  });

  it("refuses a join with a missing chunk and writes nothing", async () => {
    const store = new InMemoryByteStore();
    const keys = chunkKeys(S, F, 2);
    await store.putChunk(keys[0], bytes(4, 1));
    const joined = await store.joinChunks(keys, originalKey(S, F), 8);
    expect(joined.ok ? "ok" : joined.error.code).toBe("VALIDATION_FAILED");
    expect(store.objects.has(originalKey(S, F))).toBe(false);
  });

  it("refuses a stream shorter or longer than its size", async () => {
    const store = new InMemoryByteStore();
    async function* of(...parts: Uint8Array[]) {
      yield* parts;
    }
    const short = await store.putStream(partKey(S, F, 1, 1), of(bytes(3, 1)), 4);
    const long = await store.putStream(partKey(S, F, 1, 2), of(bytes(3, 1), bytes(3, 1)), 4);
    expect(short.ok ? "ok" : short.error.code).toBe("VALIDATION_FAILED");
    expect(long.ok ? "ok" : long.error.code).toBe("VALIDATION_FAILED");
    expect(store.objects.size).toBe(0);
  });

  it("answers absent for a key that is not there, and reads a range", async () => {
    const store = new InMemoryByteStore();
    expect(await store.getBytes(originalKey(S, F), 10)).toEqual({
      ok: true,
      value: { found: false },
    });
    expect(await store.getStream(originalKey(S, F))).toEqual({ ok: true, value: { found: false } });
    await store.putChunk(originalKey(S, F), Uint8Array.of(1, 2, 3, 4, 5));
    const range = await store.getStream(originalKey(S, F), { start: 1, end: 3 });
    expect(range.ok && range.value.found && (await drain(range.value.value))).toEqual(
      Uint8Array.of(2, 3, 4),
    );
  });

  it("refuses a whole read over its bound", async () => {
    const store = new InMemoryByteStore();
    await store.putChunk(originalKey(S, F), bytes(11, 1));
    const read = await store.getBytes(originalKey(S, F), 10);
    expect(read.ok ? "ok" : read.error.code).toBe("VALIDATION_FAILED");
  });

  it("deletes in batches of at most 1,000 and treats absent keys as deleted", async () => {
    const store = new InMemoryByteStore();
    const keys = allKeysOf(S, F, 6);
    for (const k of keys.slice(0, 10)) await store.putChunk(k, bytes(1, 1));
    const extra = Array.from({ length: 2000 }, (_, i) => `${keys[0]}-x${i}`);
    const answer = await store.deleteKeys([...keys, ...extra]);
    expect(answer).toEqual({ ok: true, value: { deleted: 10 } });
    expect(store.deleteCalls).toEqual([1000, 1000, 307]);
    expect(store.objects.size).toBe(0);
    expect(await store.deleteKeys([originalKey(S, F)])).toEqual({
      ok: true,
      value: { deleted: 0 },
    });
  });

  it("lets the worker's view list and refuses a put; the web view cannot list", async () => {
    const web = new InMemoryByteStore({ canList: false });
    const worker = web.view({ canList: true, canPut: false });
    await web.putChunk(originalKey(S, F), bytes(2, 1));
    expect(await worker.list(`intake/${S}/`)).toEqual({ ok: true, value: [originalKey(S, F)] });
    const listed = await web.list(`intake/${S}/`);
    expect(listed.ok ? "ok" : listed.error.code).toBe("STORE_UNAVAILABLE");
    const put = await worker.putChunk(originalKey(S, F), bytes(1, 1));
    expect(put.ok ? "ok" : put.error.code).toBe("STORE_UNAVAILABLE");
    expect((await worker.deleteKeys([originalKey(S, F)])).ok).toBe(true);
    expect(web.objects.size).toBe(0);
  });

  it("writes a part stream of exactly its size and answers its hash", async () => {
    const store = new InMemoryByteStore();
    async function* parts() {
      yield bytes(3, 4);
      yield bytes(2, 5);
    }
    const answer = await store.putStream(partKey(S, F, 2, 3), parts(), 5);
    expect(answer).toEqual({
      ok: true,
      value: { sizeBytes: 5, sha256: sha(Uint8Array.of(4, 4, 4, 5, 5)) },
    });
  });

  it("streams a whole key when no range is asked, and refuses a put without the right", async () => {
    const store = new InMemoryByteStore({ canPut: false });
    const readOnly = await store.putChunk(originalKey(S, F), bytes(1, 1));
    expect(readOnly.ok ? "ok" : readOnly.error.code).toBe("STORE_UNAVAILABLE");
    const writer = store.view({ canPut: true });
    await writer.putChunk(originalKey(S, F), Uint8Array.of(9, 8, 7));
    const read = await store.getStream(originalKey(S, F));
    expect(read.ok && read.value.found && [...(await drain(read.value.value))]).toEqual([9, 8, 7]);
  });

  it("keeps a stored chunk apart from the caller's buffer", async () => {
    const store = new InMemoryByteStore();
    const chunk = bytes(4, 7);
    await store.putChunk(chunkKeys(S, F, 1)[0], chunk);
    chunk.fill(0);
    const read = await store.getBytes(chunkKeys(S, F, 1)[0], 10);
    expect(read.ok && read.value.found && [...read.value.value]).toEqual([7, 7, 7, 7]);
  });
});

describe("byte store helpers", () => {
  it("splits keys into batches of the S3 limit", () => {
    expect(DELETE_BATCH).toBe(1000);
    expect(batches(Array.from({ length: 2500 }, (_, i) => i)).map((b) => b.length)).toEqual([
      1000, 1000, 500,
    ]);
    expect(batches([])).toEqual([]);
  });

  it("hashes a stream as it passes and stops once it runs past its size", async () => {
    async function* of(...parts: Uint8Array[]) {
      yield* parts;
    }
    const sink = newSink();
    const out = await drain(hashed(of(bytes(2, 1), bytes(2, 2)), sink, 4));
    expect(sink.size).toBe(4);
    expect(sink.hash.digest("hex")).toBe(sha(out));
    await expect(drain(hashed(of(bytes(3, 1), bytes(3, 1)), newSink(), 4))).rejects.toThrow(
      RangeError,
    );
  });
});
