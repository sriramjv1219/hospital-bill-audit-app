// Step 12: the intake bucket on the throwaway S3-compatible server (R-08; NFR3.10, NFR7.2,
// NFR14.4): the policy matrix, absent keys, the self-check and a 25 MB streamed join. Synthetic
// bytes only.
import { createHash } from "node:crypto";
import {
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { newId } from "@/contracts/server/ids/newId";
import { chunkKeys, originalKey, partKey, sessionPrefix } from "@/units/document-intake/files/keys";
import { INTAKE_CHUNK_SIZE } from "@/units/document-intake/model/limits";
import { describeIntakeS3, intakeS3File, intakeStoreAs, rawClient } from "./s3Harness";

jest.setTimeout(180_000);

async function outcome(client: S3Client, command: unknown): Promise<string> {
  try {
    await client.send(command as never);
    return "allowed";
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    return status === 403 ? "refused" : `error ${status ?? "?"}`;
  }
}

describeIntakeS3("document-intake intake bucket", () => {
  const bucket = () => intakeS3File()!.bucket;

  it("enforces the policy matrix: web puts, gets and deletes but cannot list; worker cannot put", async () => {
    const session = newId("SessionId");
    const file = newId("FileId");
    const key = originalKey(session, file);
    const web = rawClient("web");
    const worker = rawClient("worker");
    expect(
      await outcome(web, new PutObjectCommand({ Bucket: bucket(), Key: key, Body: "synthetic" })),
    ).toBe("allowed");
    expect(await outcome(web, new GetObjectCommand({ Bucket: bucket(), Key: key }))).toBe(
      "allowed",
    );
    expect(
      await outcome(web, new ListObjectsV2Command({ Bucket: bucket(), Prefix: "intake/" })),
    ).toBe("refused");
    expect(
      await outcome(web, new PutObjectCommand({ Bucket: bucket(), Key: "other/x", Body: "x" })),
    ).toBe("refused");
    expect(
      await outcome(worker, new PutObjectCommand({ Bucket: bucket(), Key: key, Body: "x" })),
    ).toBe("refused");
    expect(await outcome(worker, new GetObjectCommand({ Bucket: bucket(), Key: key }))).toBe(
      "allowed",
    );
    expect(
      await outcome(worker, new ListObjectsV2Command({ Bucket: bucket(), Prefix: "intake/" })),
    ).toBe("allowed");
    const listed = await intakeStoreAs("worker").list(sessionPrefix(session));
    expect(listed).toEqual({ ok: true, value: [key] });
    expect(await intakeStoreAs("worker").deleteKeys([key])).toEqual({
      ok: true,
      value: { deleted: 1 },
    });
  });

  it("answers absent for a missing key to the web credential (403 or 404) and deletes it as success", async () => {
    const key = originalKey(newId("SessionId"), newId("FileId"));
    const web = intakeStoreAs("web");
    expect(await web.getBytes(key, 10)).toEqual({ ok: true, value: { found: false } });
    expect(await web.getStream(key)).toEqual({ ok: true, value: { found: false } });
    expect(await web.deleteKeys([key, `${key}x`])).toEqual({ ok: true, value: { deleted: 2 } });
  });

  it("passes the bucket self-check of the set-up script", async () => {
    const { selfCheck } = await import("@/scripts/document-intake/s3-self-check.mjs");
    const f = intakeS3File()!;
    const results = (await selfCheck(
      { endpoint: f.endpoint, region: f.region },
      f.root,
      f.credentials,
      f.bucket,
    )) as { name: string; passed: boolean }[];
    expect(results.length).toBe(8);
    expect(results.filter((r) => !r.passed)).toEqual([]);
  });

  it("joins a 25,000,000-byte original streamed, raising memory by less than 64 MB", async () => {
    const session = newId("SessionId");
    const file = newId("FileId");
    const size = 25_000_000;
    const count = Math.ceil(size / INTAKE_CHUNK_SIZE);
    const keys = chunkKeys(session, file, count);
    const web = intakeStoreAs("web");
    const whole = createHash("sha256");
    for (let i = 0; i < count; i += 1) {
      const length = Math.min(INTAKE_CHUNK_SIZE, size - i * INTAKE_CHUNK_SIZE);
      const chunk = new Uint8Array(length).fill(i + 1);
      whole.update(chunk);
      expect((await web.putChunk(keys[i], chunk)).ok).toBe(true);
    }
    const expected = whole.digest("hex");
    await new Promise((r) => setTimeout(r, 200));
    const baseline = process.memoryUsage().rss;
    let peak = baseline;
    const sampler = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().rss);
    }, 10);
    const joined = await web.joinChunks(keys, originalKey(session, file), size);
    clearInterval(sampler);
    peak = Math.max(peak, process.memoryUsage().rss);
    expect(joined).toEqual({ ok: true, value: { sizeBytes: size, sha256: expected } });
    expect(peak - baseline).toBeLessThan(64 * 1024 * 1024);
    // The stored original matches, read back by the worker's stream.
    const read = await intakeStoreAs("worker").getStream(originalKey(session, file));
    const check = createHash("sha256");
    let readSize = 0;
    if (read.ok && read.value.found) {
      for await (const part of read.value.value) {
        check.update(part);
        readSize += part.byteLength;
      }
    }
    expect([readSize, check.digest("hex")]).toEqual([size, expected]);
    expect((await web.deleteKeys([...keys, originalKey(session, file)])).ok).toBe(true);
  });

  it("refuses a join with a missing chunk and a part stream of the wrong length", async () => {
    const session = newId("SessionId");
    const file = newId("FileId");
    const web = intakeStoreAs("web");
    const keys = chunkKeys(session, file, 2);
    await web.putChunk(keys[0], new Uint8Array(10));
    const joined = await web.joinChunks(keys, originalKey(session, file), 20);
    expect(joined.ok ? "ok" : joined.error.code).toBe("VALIDATION_FAILED");
    async function* short() {
      yield new Uint8Array(5);
    }
    const part = await web.putStream(partKey(session, file, 1, 1), short(), 10);
    expect(part.ok ? "ok" : part.error.code).toBe("VALIDATION_FAILED");
    expect(await web.getBytes(partKey(session, file, 1, 1), 100)).toEqual({
      ok: true,
      value: { found: false },
    });
    await web.deleteKeys(keys);
  });
});
