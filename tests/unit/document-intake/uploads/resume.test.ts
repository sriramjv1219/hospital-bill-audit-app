// Step 34: resumable uploads on a patchy connection (US2.10; BR3.2, BR3.3, BR3.9; NFR11.1;
// reliability-design section 6). S8, S9, the answers for a chunk at the wrong offset, parallel
// chunks, a chunk after a dropped connection, a lost raise and an abandoned write, and the offset
// naming only durably stored bytes. Synthetic bytes only.
import type { FileId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { INTAKE_CHUNK_SIZE } from "@/units/document-intake/model/limits";
import { CHUNK_ABANDONED_MS } from "@/units/document-intake/uploads/context";
import { okRun, OTHER_SESSION, SESSION, setUp, syntheticFile, type Harness } from "./harness";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error?.code);

const chunkAt = (file: Uint8Array, offset: number) =>
  file.subarray(offset, Math.min(offset + INTAKE_CHUNK_SIZE, file.byteLength));

const append = (h: Harness, fileId: FileId, file: Uint8Array, offset: number) =>
  h.service.appendChunk({ sessionId: SESSION, fileId, offset, bytes: chunkAt(file, offset) });

const offsetOf = async (h: Harness, fileId: FileId) => {
  const r = await h.service.receivedOffset({ sessionId: SESSION, fileId });
  return r.ok ? r.value.offset : r.error.code;
};

/** A gate that holds every chunk write until it is opened. */
function holdWrites(h: Harness) {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  let started = 0;
  h.bytes.before = async (op) => {
    if (op !== "putChunk") return;
    started += 1;
    await opened;
  };
  return { open, started: () => started };
}

async function untilTrue(condition: () => boolean) {
  for (let i = 0; i < 200 && !condition(); i += 1) await new Promise((r) => setImmediate(r));
}

describe("resuming an upload (S8, BR3.2, BR3.3)", () => {
  it("S8: a 20 MB file dropped at 12 MB is listed at 12,582,912 and resumes from there", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", 20_000_000, 8);
    const announced = await h.announce(file, { fileName: "Final_Bill.pdf" });
    if (!announced.ok) throw new Error("announce failed");
    const fileId = announced.value.fileId;
    for (let offset = 0; offset < 3 * INTAKE_CHUNK_SIZE; offset += INTAKE_CHUNK_SIZE) {
      expect(code(await append(h, fileId, file, offset))).toBe("OK");
    }
    // The connection drops and the page reloads: the list shows what arrived, without a name.
    const listed = await h.service.listFiles(SESSION);
    expect(listed.ok && listed.value.files).toEqual([
      expect.objectContaining({ fileId, uploadState: "receiving", receivedBytes: 12_582_912 }),
    ]);
    expect(JSON.stringify(listed)).not.toContain("Final_Bill");
    // Re-choosing the same file resumes it.
    const again = await h.announce(file, { fileName: "renamed copy.pdf" });
    expect(again).toEqual(ok({ fileId, chunkSize: INTAKE_CHUNK_SIZE }));
    expect(await offsetOf(h, fileId)).toBe(12_582_912);
    expect(code(await h.send(fileId, file, SESSION, 12_582_912))).toBe("OK");
    h.state.script = okRun(3, "FINAL BILL");
    expect(code(await h.complete(fileId))).toBe("OK");
    expect((await h.record(fileId))?.uploadState).toBe("complete");
  });

  it("takes no new place in the 20-file count when a file is announced again", async () => {
    const h = setUp();
    await h.stage();
    for (let i = 0; i < 19; i += 1) await h.upload(syntheticFile("png", 200, 100 + i));
    const unfinished = syntheticFile("pdf", INTAKE_CHUNK_SIZE + 10, 7);
    const first = await h.announce(unfinished);
    expect(first.ok).toBe(true);
    const again = await h.announce(unfinished);
    expect(again).toEqual(first);
    const twentyFirst = await h.announce(syntheticFile("pdf", 300, 99));
    expect(code(twentyFirst)).toBe("LIMIT_FILES");
    const listed = await h.service.listFiles(SESSION);
    expect(listed.ok && listed.value.files).toHaveLength(20);
  });

  it("S9: refuses the same finished PDF as ALREADY_UPLOADED and answers a retried completion as done", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", 500, 9);
    const fileId = await h.upload(file);
    h.state.script = okRun(2);
    expect(code(await h.complete(fileId))).toBe("OK");
    const pages = await h.pagesOf(fileId);
    const again = await h.announce(file);
    expect(!again.ok && again.error).toMatchObject({ code: "ALREADY_UPLOADED", fileId });
    expect(code(await h.complete(fileId))).toBe("OK");
    expect(await h.pagesOf(fileId)).toEqual(pages);
    expect(h.transport.opened).toBe(1);
  });

  it("lists every BR3.9 field of each file and never a name, in announce order", async () => {
    const h = setUp();
    await h.stage();
    const done = await h.upload(syntheticFile("pdf", 300, 21), { fileName: "Discharge_Bill.pdf" });
    h.state.script = okRun(2, "FINAL BILL");
    await h.complete(done);
    const half = syntheticFile("pdf", INTAKE_CHUNK_SIZE + 5, 22);
    const announced = await h.announce(half, { fileName: "SECRET-NAME-MARKER.pdf" });
    if (!announced.ok) throw new Error("announce failed");
    const listed = await h.service.listFiles(SESSION);
    if (!listed.ok) throw new Error("list failed");
    expect(listed.value.files.map((f) => f.fileId)).toEqual([done, announced.value.fileId]);
    expect(Object.keys(listed.value.files[0]).sort()).toEqual(
      [
        "documentId",
        "documentType",
        "fileId",
        "pageCount",
        "passwordProtected",
        "position",
        "receivedBytes",
        "sha256",
        "sizeBytes",
        "typeSource",
        "uploadState",
      ].sort(),
    );
    expect(listed.value.files[0]).toMatchObject({
      documentType: "final-bill",
      typeSource: "pdf-words",
      pageCount: 2,
      position: 1,
    });
    expect(listed.value.files[1]).toMatchObject({ uploadState: "announced", receivedBytes: 0 });
    const text = JSON.stringify(listed);
    expect(text).not.toContain("SECRET-NAME-MARKER");
    expect(text).not.toContain("Discharge_Bill");
  });

  it("sends a file again from 0 after a checksum mismatch", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", 400, 3);
    const announced = await h.announce(file);
    if (!announced.ok) throw new Error("announce failed");
    const wrong = file.slice();
    wrong[200] ^= 0xff;
    await h.send(announced.value.fileId, wrong);
    expect(code(await h.complete(announced.value.fileId))).toBe("CHECKSUM_MISMATCH");
    expect(await offsetOf(h, announced.value.fileId)).toBe(0);
    expect(code(await h.send(announced.value.fileId, file))).toBe("OK");
    expect(code(await h.complete(announced.value.fileId))).toBe("OK");
  });
});

describe("chunks at the wrong time (BR3.2, reliability-design section 6)", () => {
  async function receiving(h: Harness, size = 3 * INTAKE_CHUNK_SIZE) {
    await h.stage();
    const file = syntheticFile("pdf", size, 5);
    const announced = await h.announce(file);
    if (!announced.ok) throw new Error("announce failed");
    return { file, fileId: announced.value.fileId };
  }

  it("refuses a chunk ahead of or behind the received bytes, and moves nothing", async () => {
    const h = setUp();
    const { file, fileId } = await receiving(h);
    expect(code(await append(h, fileId, file, INTAKE_CHUNK_SIZE))).toBe("UPLOAD_OFFSET_MISMATCH");
    expect(code(await append(h, fileId, file, 0))).toBe("OK");
    expect(code(await append(h, fileId, file, 0))).toBe("UPLOAD_OFFSET_MISMATCH");
    expect(await offsetOf(h, fileId)).toBe(INTAKE_CHUNK_SIZE);
  });

  it("gives exactly one UPLOAD_OFFSET_MISMATCH to two copies of a chunk sent in parallel", async () => {
    const h = setUp();
    const { file, fileId } = await receiving(h);
    const gate = holdWrites(h);
    const first = append(h, fileId, file, 0);
    await untilTrue(() => gate.started() === 1);
    const second = await append(h, fileId, file, 0);
    gate.open();
    expect([code(await first), code(second)]).toEqual(["OK", "UPLOAD_OFFSET_MISMATCH"]);
    expect(await offsetOf(h, fileId)).toBe(INTAKE_CHUNK_SIZE);
  });

  it("refuses the next chunk while one is being written, and names only stored bytes meanwhile", async () => {
    const h = setUp();
    const { file, fileId } = await receiving(h);
    expect(code(await append(h, fileId, file, 0))).toBe("OK");
    const gate = holdWrites(h);
    const inFlight = append(h, fileId, file, INTAKE_CHUNK_SIZE);
    await untilTrue(() => gate.started() === 1);
    expect(await offsetOf(h, fileId)).toBe(INTAKE_CHUNK_SIZE);
    expect(code(await append(h, fileId, file, 2 * INTAKE_CHUNK_SIZE))).toBe(
      "UPLOAD_OFFSET_MISMATCH",
    );
    gate.open();
    expect(code(await inFlight)).toBe("OK");
    expect(await offsetOf(h, fileId)).toBe(2 * INTAKE_CHUNK_SIZE);
  });

  it("after a dropped connection, the resent chunk is refused and the offset shows it arrived", async () => {
    const h = setUp();
    const { file, fileId } = await receiving(h);
    // The chunk landed but its answer never reached the phone.
    expect(code(await append(h, fileId, file, 0))).toBe("OK");
    expect(code(await append(h, fileId, file, 0))).toBe("UPLOAD_OFFSET_MISMATCH");
    expect(await offsetOf(h, fileId)).toBe(INTAKE_CHUNK_SIZE);
    expect(code(await append(h, fileId, file, INTAKE_CHUNK_SIZE))).toBe("OK");
  });

  it("lets a chunk whose write failed be sent again at once", async () => {
    const h = setUp();
    const { file, fileId } = await receiving(h);
    h.bytes.failNext("putChunk");
    expect(code(await append(h, fileId, file, 0))).toBe("STORE_UNAVAILABLE");
    expect(await offsetOf(h, fileId)).toBe(0);
    expect(code(await append(h, fileId, file, 0))).toBe("OK");
  });

  it("lets a chunk whose raise was lost be sent again at once, the offset unchanged meanwhile", async () => {
    const h = setUp();
    const { file, fileId } = await receiving(h);
    const real = h.store.withSessionLock.bind(h.store);
    let calls = 0;
    h.store.withSessionLock = (async (...args: Parameters<typeof real>) => {
      calls += 1;
      // The second lock of this chunk is its raise (step 3).
      if (calls === 2) return { ok: false, error: { code: "STORE_UNAVAILABLE", reason: "x" } };
      return real(...args);
    }) as typeof real;
    expect(code(await append(h, fileId, file, 0))).toBe("STORE_UNAVAILABLE");
    expect(await offsetOf(h, fileId)).toBe(0);
    expect((await h.record(fileId))?.chunkWriteStartedAt).toBeUndefined();
    expect(code(await append(h, fileId, file, 0))).toBe("OK");
    expect(await offsetOf(h, fileId)).toBe(INTAKE_CHUNK_SIZE);
  });

  it("treats a write mark older than 30 s as abandoned, and refuses before then", async () => {
    const h = setUp();
    const { file, fileId } = await receiving(h);
    // A process marked the chunk and died before writing it.
    await h.store.withSessionLock(SESSION, {}, async (tx) =>
      ok(await tx.updateFile(fileId, { chunkWriteStartedAt: h.clock.now() })),
    );
    h.clock.time += CHUNK_ABANDONED_MS - 1;
    expect(code(await append(h, fileId, file, 0))).toBe("UPLOAD_OFFSET_MISMATCH");
    h.clock.time += 1;
    expect(code(await append(h, fileId, file, 0))).toBe("OK");
    expect(await offsetOf(h, fileId)).toBe(INTAKE_CHUNK_SIZE);
  });

  it("refuses a short chunk mid-file and a chunk that runs past the announced size", async () => {
    const h = setUp();
    const { file, fileId } = await receiving(h, INTAKE_CHUNK_SIZE + 100);
    const short = await h.service.appendChunk({
      sessionId: SESSION,
      fileId,
      offset: 0,
      bytes: file.subarray(0, 100),
    });
    expect(code(short)).toBe("VALIDATION_FAILED");
    expect(code(await append(h, fileId, file, 0))).toBe("OK");
    const past = await h.service.appendChunk({
      sessionId: SESSION,
      fileId,
      offset: INTAKE_CHUNK_SIZE,
      bytes: new Uint8Array(101),
    });
    expect(code(past)).toBe("VALIDATION_FAILED");
    expect(await offsetOf(h, fileId)).toBe(INTAKE_CHUNK_SIZE);
  });

  it("refuses a chunk for a file that is no longer receiving", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", 300, 2);
    const fileId = await h.upload(file);
    h.state.script = okRun(1);
    await h.complete(fileId);
    expect(code(await append(h, fileId, file, 0))).toBe("UPLOAD_OFFSET_MISMATCH");
  });

  it("answers NOT_FOUND for the offset of a removed file or of another session's file", async () => {
    const h = setUp();
    const { fileId } = await receiving(h);
    const foreign = await h.service.receivedOffset({ sessionId: OTHER_SESSION, fileId });
    expect(code(foreign)).toBe("NOT_FOUND");
    await h.service.removeFile({ sessionId: SESSION, fileId });
    expect(await offsetOf(h, fileId)).toBe("NOT_FOUND");
  });
});
