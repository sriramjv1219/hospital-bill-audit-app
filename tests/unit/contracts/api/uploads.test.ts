// The chunked upload routes and their limits (FR4.4, D-CD3, D-CD16; security-design.md
// section 11; US2.1). Since document-intake code-generation Step 50 the routes reach the unit, the
// container's default C8: the bill stage is answered first, the made-up bytes open as a PDF, the
// bytes go to an in-memory byte store the test can see, and a scripted fake renderer cuts them.
// Every byte sent is made up.
import * as uploadFileRoute from "@/app/api/uploads/[fileId]/route";
import * as uploadsRoute from "@/app/api/uploads/route";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import type { SessionId } from "@/contracts/types/ids";
import { processSingleton } from "@/contracts/server/config/processSingleton";
import { readRuntimeConfig } from "@/contracts/server/config/runtimeConfig";
import { createContainer, getContainer } from "@/contracts/standins/container";
import { MAX_FILE_BYTES, MAX_FILES } from "@/units/document-intake/model/limits";
import { FakeTransport } from "../../document-intake/render/fakeRenderer";
import { FaultyBytes, okRun, syntheticFile } from "../../document-intake/uploads/harness";
import { apiEnv, call, FOREIGN, jsonOf, sha256, type ApiEnv } from "./helpers";
import {
  announce,
  complete,
  giveConsent,
  openSession as openGatedSession,
  receivedOffset,
  sendChunk,
  setBillStage,
  startSession,
  uploadFile,
} from "./journey";

let env: ApiEnv;
let bytesStore: FaultyBytes;
beforeEach(async () => {
  env = await apiEnv();
  bytesStore = new FaultyBytes();
  const config = readRuntimeConfig(process.env);
  if (!config.ok) throw new Error(config.error.reason);
  processSingleton("stand-in-container", () =>
    createContainer(config.value, {
      intake: { bytes: bytesStore, transport: new FakeTransport(okRun(1)) },
    }),
  );
});
afterEach(async () => {
  await env.cleanup();
});

/** A session with both gates passed and the bill stage answered. */
async function openSession(): Promise<string> {
  const cookie = await openGatedSession();
  await setBillStage(cookie);
  return cookie;
}

/** The byte-store keys held for a file. */
async function keysOf(cookie: string, fileId: string): Promise<string[]> {
  const resolved = await getContainer().sessionPrivacy.resolveSession({ cookieValue: cookie });
  if (!resolved.ok) throw new Error("no session");
  return bytesStore.keysOf(resolved.value.sessionId as SessionId).filter((k) => k.includes(fileId));
}

let seed = 0;
/** Made-up bytes that open as a PDF by their first bytes. */
const madeUp = (size: number) => syntheticFile("pdf", size, (seed += 1));

describe("POST /api/uploads (announce)", () => {
  it("accepts a file of exactly 25,000,000 bytes and returns the 4 MiB chunk size", async () => {
    const cookie = await openSession();
    const response = await announce(cookie, MAX_FILE_BYTES);
    expect(response.status).toBe(201);
    const body = await jsonOf(response);
    expect(body.fileId).toMatch(/^fil_[A-Za-z0-9_-]{22}$/);
    expect(body.chunkSize).toBe(CHUNK_SIZE);
  });

  it("refuses one byte more with 409 LIMIT_FILE_SIZE and the limit named", async () => {
    const cookie = await openSession();
    const response = await announce(cookie, MAX_FILE_BYTES + 1);
    expect(response.status).toBe(409);
    expect(await jsonOf(response)).toEqual({
      code: "LIMIT_FILE_SIZE",
      message: expect.stringMatching(/25 MB/),
      limit: MAX_FILE_BYTES,
    });
  });

  it("accepts the 20th file and refuses the 21st with 409 LIMIT_FILES", async () => {
    const cookie = await openSession();
    // Each a different file: the same size and SHA-256 again would resume the first (BR3.3).
    const digest = (n: number) => n.toString(16).padStart(64, "0");
    for (let n = 1; n <= MAX_FILES; n += 1) {
      expect((await announce(cookie, 10, digest(n))).status).toBe(201);
    }
    const response = await announce(cookie, 10, digest(MAX_FILES + 1));
    expect(response.status).toBe(409);
    expect(await jsonOf(response)).toMatchObject({ code: "LIMIT_FILES", limit: MAX_FILES });
  });

  it("refuses an upload before the declarations with GATE_NOT_PASSED (gates on the server)", async () => {
    const cookie = await startSession();
    await giveConsent(cookie);
    const response = await announce(cookie, 10);
    expect(response.status).toBe(403);
    expect((await jsonOf(response)).code).toBe("GATE_NOT_PASSED");
  });

  it("refuses a malformed announce body and a foreign origin", async () => {
    const cookie = await openSession();
    const bad = await call(uploadsRoute.POST, "POST", "/uploads", {
      cookie,
      json: { fileName: "bill.pdf", sizeBytes: -1, sha256: "zz", mediaType: "pdf" },
    });
    expect(bad.status).toBe(422);
    const foreign = await call(uploadsRoute.POST, "POST", "/uploads", {
      cookie,
      origin: FOREIGN,
      json: {
        fileName: "bill.pdf",
        sizeBytes: 1,
        sha256: "0".repeat(64),
        mediaType: "application/pdf",
        groupingKey: "g1",
      },
    });
    expect(foreign.status).toBe(403);
  });
});

describe("PATCH and HEAD /api/uploads/{fileId}", () => {
  it("stores a chunk at the received offset and reports the offset in Upload-Offset", async () => {
    const cookie = await openSession();
    // A chunk is the chunk size or the exact remainder (security-design section 3).
    const bytes = madeUp(CHUNK_SIZE + 1000);
    const fileId = String(
      (await jsonOf(await announce(cookie, bytes.byteLength, sha256(bytes)))).fileId,
    );
    expect((await sendChunk(cookie, fileId, 0, bytes.subarray(0, CHUNK_SIZE))).status).toBe(204);
    const head = await receivedOffset(cookie, fileId);
    expect(head.status).toBe(200);
    expect(head.headers.get("upload-offset")).toBe(String(CHUNK_SIZE));
    expect(head.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a chunk at the wrong offset with 409 UPLOAD_OFFSET_MISMATCH", async () => {
    const cookie = await openSession();
    const fileId = String((await jsonOf(await announce(cookie, 1000))).fileId);
    const response = await sendChunk(cookie, fileId, 500, madeUp(100));
    expect(response.status).toBe(409);
    expect((await jsonOf(response)).code).toBe("UPLOAD_OFFSET_MISMATCH");
  });

  it("refuses a chunk over 4,194,304 bytes and stores none of it", async () => {
    const cookie = await openSession();
    const fileId = String((await jsonOf(await announce(cookie, MAX_FILE_BYTES))).fileId);
    const response = await sendChunk(cookie, fileId, 0, madeUp(CHUNK_SIZE + 1));
    expect(response.status).toBe(422);
    expect((await jsonOf(response)).code).toBe("VALIDATION_FAILED");
    expect((await receivedOffset(cookie, fileId)).headers.get("upload-offset")).toBe("0");
  });

  it("refuses a missing or malformed Upload-Offset header and an empty chunk", async () => {
    const cookie = await openSession();
    const fileId = String((await jsonOf(await announce(cookie, 100))).fileId);
    const variants: Record<string, string>[] = [
      {},
      { "Upload-Offset": "-1" },
      { "Upload-Offset": "01" },
    ];
    for (const headers of variants) {
      const response = await call(uploadFileRoute.PATCH, "PATCH", `/uploads/${fileId}`, {
        cookie,
        params: { fileId },
        bytes: madeUp(10),
        headers,
      });
      expect(response.status).toBe(422);
    }
    expect((await sendChunk(cookie, fileId, 0, new Uint8Array())).status).toBe(422);
  });

  it("answers NOT_FOUND for another session's file and for a bad file ID", async () => {
    const owner = await openSession();
    const fileId = String((await jsonOf(await announce(owner, 100))).fileId);
    const other = await openSession();
    const crossSession = await receivedOffset(other, fileId);
    expect(crossSession.status).toBe(404);
    const missing = await receivedOffset(owner, `fil_${"B".repeat(22)}`);
    expect(missing.status).toBe(404);
    expect((await receivedOffset(owner, "not-an-id")).status).toBe(422);
  });

  it("resumes from the HEAD offset after a mismatch and completes with the right checksum", async () => {
    const cookie = await openSession();
    const bytes = madeUp(CHUNK_SIZE + 5000);
    const fileId = String(
      (await jsonOf(await announce(cookie, bytes.byteLength, sha256(bytes)))).fileId,
    );
    expect((await sendChunk(cookie, fileId, 0, bytes.subarray(0, CHUNK_SIZE))).status).toBe(204);
    // The browser lost track and resends the first chunk: refused, then it asks and resumes.
    expect((await sendChunk(cookie, fileId, 0, bytes.subarray(0, CHUNK_SIZE))).status).toBe(409);
    const offset = Number((await receivedOffset(cookie, fileId)).headers.get("upload-offset"));
    expect(offset).toBe(CHUNK_SIZE);
    expect((await sendChunk(cookie, fileId, offset, bytes.subarray(offset))).status).toBe(204);
    expect((await complete(cookie, fileId)).status).toBe(200);
  });
});

describe("POST /api/uploads/{fileId}/complete and DELETE /api/uploads/{fileId}", () => {
  it("refuses a file whose checksum does not match with 422 CHECKSUM_MISMATCH", async () => {
    const cookie = await openSession();
    const bytes = madeUp(100);
    const fileId = String((await jsonOf(await announce(cookie, 100, "a".repeat(64)))).fileId);
    await sendChunk(cookie, fileId, 0, bytes);
    const response = await complete(cookie, fileId);
    expect(response.status).toBe(422);
    expect((await jsonOf(response)).code).toBe("CHECKSUM_MISMATCH");
  });

  it("refuses completion without a session and from a foreign origin", async () => {
    const cookie = await openSession();
    const fileId = await uploadFile(cookie, madeUp(50));
    const noSession = await call(uploadFileRoute.DELETE, "DELETE", `/uploads/${fileId}`, {
      params: { fileId },
    });
    expect(noSession.status).toBe(401);
    const foreign = await call(uploadFileRoute.DELETE, "DELETE", `/uploads/${fileId}`, {
      cookie,
      params: { fileId },
      origin: FOREIGN,
    });
    expect(foreign.status).toBe(403);
  });

  it("removes a file: the original and its chunks are deleted (US7.5)", async () => {
    const cookie = await openSession();
    const fileId = await uploadFile(cookie, madeUp(2000));
    expect(await keysOf(cookie, fileId)).not.toEqual([]);
    const response = await call(uploadFileRoute.DELETE, "DELETE", `/uploads/${fileId}`, {
      cookie,
      params: { fileId },
    });
    expect(response.status).toBe(204);
    expect(await keysOf(cookie, fileId)).toEqual([]);
    expect(await env.leftovers()).toEqual([]);
  });

  it("a DELETE racing a PATCH for the same file leaves no bytes and the file stays removed (R-02)", async () => {
    const cookie = await openSession();
    const bytes = madeUp(600);
    const fileId = String((await jsonOf(await announce(cookie, 600, sha256(bytes)))).fileId);
    // Hold the chunk write inside the byte store, so the DELETE arrives while it is under way.
    let open!: () => void;
    let markEntered!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const entered = new Promise<void>((resolve) => (markEntered = resolve));
    bytesStore.before = async (op) => {
      if (op !== "putChunk") return;
      bytesStore.before = undefined;
      markEntered();
      await gate;
    };
    const patching = sendChunk(cookie, fileId, 0, bytes);
    await entered;
    const deleting = call(uploadFileRoute.DELETE, "DELETE", `/uploads/${fileId}`, {
      cookie,
      params: { fileId },
    });
    open();
    const [patched, deleted] = await Promise.all([patching, deleting]);
    // The removal waits for the chunk under way, then deletes it with the file (W7).
    expect(patched.status).toBe(204);
    expect(deleted.status).toBe(204);
    expect(await keysOf(cookie, fileId)).toEqual([]);
    // A removed file is gone for the family: it answers NOT_FOUND and takes no chunk.
    expect((await receivedOffset(cookie, fileId)).status).toBe(404);
    expect((await sendChunk(cookie, fileId, 0, bytes)).status).toBe(404);
    expect(await keysOf(cookie, fileId)).toEqual([]);
  });
});
