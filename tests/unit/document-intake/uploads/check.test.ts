// session-privacy code-generation Step 18: document-intake's `checkChunk` (C8; session-privacy NFR
// Requirements R-12, security-design section 6; NFR7.9). It answers as `appendChunk` would for a
// chunk with the given first bytes and length, stores no bytes and sets no write mark; only an
// unsupported format changes the file (marked refused, keys of an abandoned write deleted).
// Synthetic bytes only.
import type { FileId } from "@/contracts/types/ids";
import { INTAKE_CHUNK_SIZE } from "@/units/document-intake/model/limits";
import { CHUNK_ABANDONED_MS } from "@/units/document-intake/uploads/context";
import { SESSION, setUp, syntheticFile, type Harness } from "./harness";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error?.code);

const chunkAt = (file: Uint8Array, offset: number, size = INTAKE_CHUNK_SIZE) =>
  file.subarray(offset, Math.min(offset + size, file.byteLength));

/** The check of the chunk `bytes` would be at `offset`. */
const check = (h: Harness, fileId: FileId, bytes: Uint8Array, offset: number) =>
  h.service.checkChunk({
    sessionId: SESSION,
    fileId,
    offset,
    firstBytes: bytes.subarray(0, Math.min(1024, bytes.byteLength)),
    size: bytes.byteLength,
  });

const append = (h: Harness, fileId: FileId, bytes: Uint8Array, offset: number) =>
  h.service.appendChunk({ sessionId: SESSION, fileId, offset, bytes });

/** A staged session with one announced file; answers its ID. */
async function announced(h: Harness, file: Uint8Array): Promise<FileId> {
  await h.stage();
  const answer = await h.announce(file);
  if (!answer.ok) throw new Error(`announce failed: ${answer.error.code}`);
  return answer.value.fileId;
}

/** The file's record with the fields a check must never touch. */
async function untouched(h: Harness, fileId: FileId) {
  const r = await h.record(fileId);
  return r && { state: r.uploadState, received: r.receivedBytes, mark: r.chunkWriteStartedAt };
}

/**
 * Every refusal `appendChunk` gives at step 1: the same state is checked, then appended, and the
 * two codes must agree. Each case builds its own state.
 */
const refusalCases: [
  string,
  (h: Harness) => Promise<{ fileId: FileId; bytes: Uint8Array; offset: number }>,
  string,
][] = [
  [
    "an unknown file",
    async (h) => {
      await announced(h, syntheticFile("pdf", 1_000));
      const other = syntheticFile("pdf", 1_000, 2);
      return { fileId: "fil_UUUUUUUUUUUUUUUUUUUUUU" as FileId, bytes: other, offset: 0 };
    },
    "NOT_FOUND",
  ],
  [
    "a removed file",
    async (h) => {
      const file = syntheticFile("pdf", 1_000);
      const fileId = await announced(h, file);
      await h.service.removeFile({ sessionId: SESSION, fileId });
      return { fileId, bytes: file, offset: 0 };
    },
    "NOT_FOUND",
  ],
  [
    "a wrong offset",
    async (h) => {
      const file = syntheticFile("pdf", 2 * INTAKE_CHUNK_SIZE + 10);
      const fileId = await announced(h, file);
      return { fileId, bytes: chunkAt(file, INTAKE_CHUNK_SIZE), offset: INTAKE_CHUNK_SIZE };
    },
    "UPLOAD_OFFSET_MISMATCH",
  ],
  [
    "a chunk past the announced size",
    async (h) => {
      const file = syntheticFile("pdf", 1_000);
      const fileId = await announced(h, file);
      return { fileId, bytes: syntheticFile("pdf", 1_001), offset: 0 };
    },
    "VALIDATION_FAILED",
  ],
  [
    "a chunk of the wrong size",
    async (h) => {
      const file = syntheticFile("pdf", 2 * INTAKE_CHUNK_SIZE + 10);
      const fileId = await announced(h, file);
      return { fileId, bytes: chunkAt(file, 0, 4_096), offset: 0 };
    },
    "VALIDATION_FAILED",
  ],
  [
    "a refused file (not receiving)",
    async (h) => {
      const file = syntheticFile("docx", 1_000);
      const fileId = await announced(h, file);
      await append(h, fileId, file, 0);
      return { fileId, bytes: syntheticFile("pdf", 1_000), offset: 0 };
    },
    "UPLOAD_OFFSET_MISMATCH",
  ],
  [
    "a session whose deletion has started",
    async (h) => {
      const file = syntheticFile("pdf", 1_000);
      const fileId = await announced(h, file);
      // The deletion starts and stops part-way: its marker stays while the bytes cannot go.
      h.bytes.failNext("deleteKeys", "always");
      h.bytes.failNext("list", "always");
      h.bytes.failNext("listObjects", "always");
      await h.service.deleteSessionData(SESSION);
      return { fileId, bytes: file, offset: 0 };
    },
    "SESSION_INVALID",
  ],
];

describe("checkChunk (R-12)", () => {
  it.each(refusalCases)(
    "refuses %s with the code appendChunk gives, changing nothing",
    async (_name, build, expected) => {
      const h = setUp();
      const { fileId, bytes, offset } = await build(h);
      const before = await untouched(h, fileId);
      const keysBefore = h.bytes.keysOf(SESSION, fileId);
      expect(code(await check(h, fileId, bytes, offset))).toBe(expected);
      expect(await untouched(h, fileId)).toEqual(before);
      expect(h.bytes.keysOf(SESSION, fileId)).toEqual(keysBefore);
      // appendChunk on the same state agrees.
      expect(code(await append(h, fileId, bytes, offset))).toBe(expected);
    },
  );

  it("passes a good first chunk without storing a byte or setting the write mark", async () => {
    const h = setUp();
    const file = syntheticFile("pdf", 2 * INTAKE_CHUNK_SIZE + 10);
    const fileId = await announced(h, file);
    const before = await untouched(h, fileId);
    expect(code(await check(h, fileId, chunkAt(file, 0), 0))).toBe("OK");
    expect(await untouched(h, fileId)).toEqual(before);
    expect(h.bytes.keysOf(SESSION, fileId)).toEqual([]);
    expect(h.bytes.calls).not.toContain("putChunk");
    // The chunk itself is then accepted.
    expect(code(await append(h, fileId, chunkAt(file, 0), 0))).toBe("OK");
  });

  it("passes a later chunk at the received offset", async () => {
    const h = setUp();
    const file = syntheticFile("pdf", 2 * INTAKE_CHUNK_SIZE + 10);
    const fileId = await announced(h, file);
    await append(h, fileId, chunkAt(file, 0), 0);
    const next = chunkAt(file, INTAKE_CHUNK_SIZE);
    expect(code(await check(h, fileId, next, INTAKE_CHUNK_SIZE))).toBe("OK");
    expect((await h.record(fileId))?.receivedBytes).toBe(INTAKE_CHUNK_SIZE);
  });

  it("marks an unsupported first chunk refused, as appendChunk does, and stores nothing", async () => {
    const checked = setUp();
    const appended = setUp();
    const file = syntheticFile("docx", 1_000);
    const checkedId = await announced(checked, file);
    const appendedId = await announced(appended, file);
    expect(code(await check(checked, checkedId, file, 0))).toBe("UNSUPPORTED_FORMAT");
    expect(code(await append(appended, appendedId, file, 0))).toBe("UNSUPPORTED_FORMAT");
    const a = await checked.record(checkedId);
    const b = await appended.record(appendedId);
    expect([a?.uploadState, a?.refusalCode]).toEqual(["refused", "UNSUPPORTED_FORMAT"]);
    expect([b?.uploadState, b?.refusalCode]).toEqual([a?.uploadState, a?.refusalCode]);
    expect(checked.bytes.keysOf(SESSION, checkedId)).toEqual([]);
  });

  it("deletes the keys an abandoned earlier write left when the format is refused", async () => {
    const h = setUp();
    const file = syntheticFile("pdf", 1_000);
    const fileId = await announced(h, file);
    // A key an abandoned write left behind, as the store would hold it.
    await h.bytes.inner.putChunk(`intake/${SESSION}/${fileId}/c/0`, Uint8Array.of(1, 2, 3));
    expect(h.bytes.keysOf(SESSION, fileId).length).toBeGreaterThan(0);
    expect(code(await check(h, fileId, syntheticFile("docx", 1_000), 0))).toBe(
      "UNSUPPORTED_FORMAT",
    );
    expect(h.bytes.keysOf(SESSION, fileId)).toEqual([]);
  });

  it("refuses while another chunk of the file is being written, then passes once it counts as abandoned", async () => {
    const h = setUp();
    const file = syntheticFile("pdf", 2 * INTAKE_CHUNK_SIZE + 10);
    const fileId = await announced(h, file);
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    h.bytes.before = async (op) => {
      if (op === "putChunk") await opened;
    };
    const first = append(h, fileId, chunkAt(file, 0), 0);
    for (let i = 0; i < 50 && (await h.record(fileId))?.chunkWriteStartedAt === undefined; i += 1) {
      await new Promise((r) => setImmediate(r));
    }
    expect(code(await check(h, fileId, chunkAt(file, 0), 0))).toBe("UPLOAD_OFFSET_MISMATCH");
    h.clock.time += CHUNK_ABANDONED_MS;
    expect(code(await check(h, fileId, chunkAt(file, 0), 0))).toBe("OK");
    open();
    await first;
  });

  it("refuses a malformed input with VALIDATION_FAILED, such as first bytes over 1,024", async () => {
    const h = setUp();
    const file = syntheticFile("pdf", 2 * INTAKE_CHUNK_SIZE + 10);
    const fileId = await announced(h, file);
    const answer = await h.service.checkChunk({
      sessionId: SESSION,
      fileId,
      offset: 0,
      firstBytes: file.subarray(0, 1025),
      size: INTAKE_CHUNK_SIZE,
    });
    expect(code(answer)).toBe("VALIDATION_FAILED");
  });

  it("answers STORE_UNAVAILABLE when the session lock cannot be taken", async () => {
    const h = setUp({ lockTimeoutMs: 1 });
    const file = syntheticFile("pdf", 1_000);
    const fileId = await announced(h, file);
    let release!: () => void;
    const held = h.store.withSessionLock(SESSION, {}, async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return { ok: true as const, value: undefined };
    });
    const answer = await check(h, fileId, file, 0);
    release();
    await held;
    expect(["STORE_UNAVAILABLE", "SERVICE_UNAVAILABLE"]).toContain(code(answer));
    expect(await untouched(h, fileId)).toEqual({
      state: "announced",
      received: 0,
      mark: undefined,
    });
  });
});
