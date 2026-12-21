// Business-logic tests for the bill stage, announce, chunks and the listing (code-generation
// Step 20; W1 to W3; BR1.1, BR1.4, BR2.1, BR2.2, BR3.1 to BR3.3, BR3.5, BR3.9, BR4.1, BR4.2;
// S4, S6 to S9; reliability-design section 6). Synthetic bytes only.
import { INTAKE_CHUNK_SIZE, MAX_FILE_BYTES } from "@/units/document-intake/model/limits";
import { CHUNK_ABANDONED_MS } from "@/units/document-intake/uploads/context";
import { OTHER_SESSION, SESSION, setUp, sha256, syntheticFile } from "./harness";

describe("the bill stage (W1; AC2.11.2)", () => {
  it("is answered, changed and read back in the checklist", async () => {
    const h = setUp();
    expect((await h.service.checklist(SESSION)).ok).toBe(true);
    expect(await h.stage(SESSION, "still-in-hospital")).toEqual({ ok: true, value: undefined });
    const first = await h.service.checklist(SESSION);
    expect(first.ok && first.value.billStage).toBe("still-in-hospital");
    await h.stage(SESSION, "already-paid");
    const second = await h.service.checklist(SESSION);
    expect(second.ok && second.value.billStage).toBe("already-paid");
  });

  it("is required before any file is announced (BR1.4)", async () => {
    const h = setUp();
    const refused = await h.announce(syntheticFile("pdf", 2_000));
    expect(!refused.ok && refused.error.code).toBe("BILL_STAGE_REQUIRED");
  });

  it("refuses an unknown stage and an unknown field", async () => {
    const h = setUp();
    const bad = await h.service.setBillStage({ sessionId: SESSION, billStage: "tomorrow" });
    expect(!bad.ok && bad.error.code).toBe("VALIDATION_FAILED");
    const extra = await h.service.setBillStage({
      sessionId: SESSION,
      billStage: "at-discharge",
      note: "x",
    });
    expect(!extra.ok && extra.error.code).toBe("VALIDATION_FAILED");
  });
});

describe("announce (W2)", () => {
  it("answers a file ID and the 4 MiB chunk size", async () => {
    const h = setUp();
    await h.stage();
    const announced = await h.announce(syntheticFile("pdf", 2_000));
    expect(announced.ok && announced.value.chunkSize).toBe(INTAKE_CHUNK_SIZE);
    expect(announced.ok && announced.value.fileId).toMatch(/^fil_/);
  });

  it("accepts exactly 25,000,000 bytes and refuses 25,000,001 at announce (S6)", async () => {
    const h = setUp();
    await h.stage();
    const exact = await h.service.announceFile({
      sessionId: SESSION,
      fileName: "a.pdf",
      sizeBytes: MAX_FILE_BYTES,
      sha256: "a".repeat(64),
      mediaType: "application/pdf",
      groupingKey: "g1",
    });
    expect(exact.ok).toBe(true);
    const over = await h.service.announceFile({
      sessionId: SESSION,
      fileName: "b.pdf",
      sizeBytes: MAX_FILE_BYTES + 1,
      sha256: "b".repeat(64),
      mediaType: "application/pdf",
      groupingKey: "g1",
    });
    expect(!over.ok && over.error).toMatchObject({
      code: "LIMIT_FILE_SIZE",
      limit: MAX_FILE_BYTES,
    });
  });

  it("refuses the 21st file with the limit named, keeping the 20 (S4)", async () => {
    const h = setUp();
    await h.stage();
    for (let i = 0; i < 20; i += 1) {
      const a = await h.announce(syntheticFile("pdf", 100, i + 1));
      expect(a.ok).toBe(true);
    }
    const refused = await h.announce(syntheticFile("pdf", 100, 99));
    expect(!refused.ok && refused.error).toMatchObject({ code: "LIMIT_FILES", limit: 20 });
    const listed = await h.service.listFiles(SESSION);
    expect(listed.ok && listed.value.files).toHaveLength(20);
  });

  it("refuses exactly one of 21 files announced in parallel (S4)", async () => {
    const h = setUp();
    await h.stage();
    const answers = await Promise.all(
      Array.from({ length: 21 }, (_, i) => h.announce(syntheticFile("pdf", 100, i + 1))),
    );
    expect(answers.filter((a) => !a.ok && a.error.code === "LIMIT_FILES")).toHaveLength(1);
    expect(answers.filter((a) => a.ok)).toHaveLength(20);
  });

  it("resumes an unfinished file and refuses a finished one as ALREADY_UPLOADED (S8, S9)", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", 2_000);
    const first = await h.announce(file);
    const again = await h.announce(file, { fileName: "other-name.pdf" });
    expect(again).toEqual(first);
    if (!first.ok) throw new Error("announce failed");
    await h.send(first.value.fileId, file);
    h.state.script = (await import("./harness")).okRun(1);
    expect((await h.complete(first.value.fileId)).ok).toBe(true);
    const third = await h.announce(file);
    expect(!third.ok && third.error).toMatchObject({
      code: "ALREADY_UPLOADED",
      fileId: first.value.fileId,
    });
  });

  it("refuses a replacement of a page that was not asked for again", async () => {
    const h = setUp();
    await h.stage();
    const refused = await h.announce(syntheticFile("jpeg", 500), {
      replacesPageId: `pag_${"P".repeat(22)}`,
    });
    expect(!refused.ok && refused.error.code).toBe("VALIDATION_FAILED");
  });

  it("refuses an announce after the session's deletion started", async () => {
    const h = setUp();
    await h.stage();
    await h.service.deleteSessionData(SESSION);
    const late = await h.announce(syntheticFile("pdf", 100));
    expect(late.ok).toBe(false);
  });
});

describe("chunks (W3; reliability-design section 6)", () => {
  it("receives a multi-chunk file and reports the offset after a break (S8)", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", INTAKE_CHUNK_SIZE * 2 + 100);
    const a = await h.announce(file);
    if (!a.ok) throw new Error("announce failed");
    const fileId = a.value.fileId;
    await h.service.appendChunk({
      sessionId: SESSION,
      fileId,
      offset: 0,
      bytes: file.subarray(0, INTAKE_CHUNK_SIZE),
    });
    expect(await h.service.receivedOffset({ sessionId: SESSION, fileId })).toEqual({
      ok: true,
      value: { offset: INTAKE_CHUNK_SIZE },
    });
    const listed = await h.service.listFiles(SESSION);
    expect(listed.ok && listed.value.files[0]).toMatchObject({
      uploadState: "receiving",
      receivedBytes: INTAKE_CHUNK_SIZE,
      sizeBytes: file.byteLength,
    });
    expect((await h.send(fileId, file, SESSION, INTAKE_CHUNK_SIZE)).ok).toBe(true);
    const done = await h.service.receivedOffset({ sessionId: SESSION, fileId });
    expect(done.ok && done.value.offset).toBe(file.byteLength);
    expect(h.bytes.keysOf(SESSION, fileId)).toHaveLength(3);
  });

  it("refuses a wrong offset and a chunk past the announced size", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", 1_000);
    const a = await h.announce(file);
    if (!a.ok) throw new Error("announce failed");
    const wrong = await h.service.appendChunk({
      sessionId: SESSION,
      fileId: a.value.fileId,
      offset: 10,
      bytes: file.subarray(10, 20),
    });
    expect(!wrong.ok && wrong.error.code).toBe("UPLOAD_OFFSET_MISMATCH");
    const past = await h.service.appendChunk({
      sessionId: SESSION,
      fileId: a.value.fileId,
      offset: 0,
      bytes: syntheticFile("pdf", 1_001),
    });
    expect(!past.ok && past.error.code).toBe("VALIDATION_FAILED");
  });

  it("refuses a renamed .docx on its first chunk with no bytes kept (S7)", async () => {
    const h = setUp();
    await h.stage();
    const docx = syntheticFile("docx", 3_000);
    const a = await h.announce(docx, { fileName: "bill.pdf" });
    if (!a.ok) throw new Error("announce failed");
    const sent = await h.send(a.value.fileId, docx);
    expect(!sent.ok && sent.error.code).toBe("UNSUPPORTED_FORMAT");
    expect(h.bytes.keysOf(SESSION, a.value.fileId)).toEqual([]);
    const listed = await h.service.listFiles(SESSION);
    expect(listed.ok && listed.value.files[0]).toMatchObject({
      uploadState: "refused",
      refusalCode: "UNSUPPORTED_FORMAT",
    });
  });

  it("refuses a second chunk while one is being written, and lets it go after 30 s", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", 1_000);
    const a = await h.announce(file);
    if (!a.ok) throw new Error("announce failed");
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    h.bytes.before = (op) => (op === "putChunk" ? held : undefined);
    const first = h.service.appendChunk({
      sessionId: SESSION,
      fileId: a.value.fileId,
      offset: 0,
      bytes: file,
    });
    await new Promise((r) => setTimeout(r, 20));
    h.bytes.before = undefined;
    const second = await h.service.appendChunk({
      sessionId: SESSION,
      fileId: a.value.fileId,
      offset: 0,
      bytes: file,
    });
    expect(!second.ok && second.error.code).toBe("UPLOAD_OFFSET_MISMATCH");
    h.clock.time += CHUNK_ABANDONED_MS + 1;
    const taken = await h.service.appendChunk({
      sessionId: SESSION,
      fileId: a.value.fileId,
      offset: 0,
      bytes: file,
    });
    expect(taken.ok).toBe(true);
    release();
    // The first writer finds its mark taken over and leaves the key to the new owner.
    const late = await first;
    expect(!late.ok && late.error.code).toBe("UPLOAD_OFFSET_MISMATCH");
    expect(h.bytes.keysOf(SESSION, a.value.fileId)).toHaveLength(1);
  });

  it("answers SESSION_INVALID and deletes the chunk when deletion starts mid-write (R-18)", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", 1_000);
    const a = await h.announce(file);
    if (!a.ok) throw new Error("announce failed");
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    h.bytes.before = (op) => (op === "putChunk" ? held : undefined);
    const writing = h.service.appendChunk({
      sessionId: SESSION,
      fileId: a.value.fileId,
      offset: 0,
      bytes: file,
    });
    await new Promise((r) => setTimeout(r, 20));
    h.bytes.before = undefined;
    await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.markDeletionStarted(h.clock.now());
      return { ok: true, value: undefined };
    });
    release();
    const answer = await writing;
    expect(!answer.ok && answer.error.code).toBe("SESSION_INVALID");
    expect(h.bytes.keysOf(SESSION)).toEqual([]);
  });

  it("answers STORE_UNAVAILABLE when the chunk is not stored, and the retry succeeds", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", 1_000);
    const a = await h.announce(file);
    if (!a.ok) throw new Error("announce failed");
    h.bytes.failNext("putChunk");
    const failed = await h.send(a.value.fileId, file);
    expect(!failed.ok && failed.error.code).toBe("STORE_UNAVAILABLE");
    expect((await h.send(a.value.fileId, file)).ok).toBe(true);
  });

  it("keeps sessions apart: another session's file is NOT_FOUND", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", 1_000);
    const a = await h.announce(file);
    if (!a.ok) throw new Error("announce failed");
    const foreign = await h.service.receivedOffset({
      sessionId: OTHER_SESSION,
      fileId: a.value.fileId,
    });
    expect(!foreign.ok && foreign.error.code).toBe("NOT_FOUND");
    const sent = await h.send(a.value.fileId, file, OTHER_SESSION);
    expect(!sent.ok && sent.error.code).toBe("NOT_FOUND");
  });
});

describe("placement and the listing (BR3.9, BR4.1, BR4.2)", () => {
  it("puts a PDF in a document of its own and photos of one grouping key together, in announce order", async () => {
    const h = setUp();
    await h.stage();
    const pdf = syntheticFile("pdf", 500, 1);
    const p1 = syntheticFile("jpeg", 500, 2);
    const p2 = syntheticFile("png", 500, 3);
    const other = syntheticFile("jpeg", 500, 4);
    const aPdf = await h.announce(pdf);
    const a1 = await h.announce(p1, { groupingKey: "camera" });
    const a2 = await h.announce(p2, { groupingKey: "camera" });
    const a3 = await h.announce(other, { groupingKey: "elsewhere" });
    if (!aPdf.ok || !a1.ok || !a2.ok || !a3.ok) throw new Error("announce failed");
    // The second photo's first chunk arrives first: positions still follow the announce order.
    await h.send(a2.value.fileId, p2);
    await h.send(a1.value.fileId, p1);
    await h.send(aPdf.value.fileId, pdf);
    await h.send(a3.value.fileId, other);
    const listed = await h.service.listFiles(SESSION);
    if (!listed.ok) throw new Error("list failed");
    const [lp, l1, l2, l3] = listed.value.files;
    expect(lp.position).toBe(1);
    expect(l1.documentId).toBe(l2.documentId);
    expect([l1.position, l2.position]).toEqual([1, 2]);
    expect(l3.documentId).not.toBe(l1.documentId);
    expect(lp.documentId).not.toBe(l1.documentId);
  });

  it("lists files without any name, and an empty session lists none", async () => {
    const h = setUp();
    expect(await h.service.listFiles(SESSION)).toEqual({ ok: true, value: { files: [] } });
    await h.stage();
    const file = syntheticFile("pdf", 300);
    await h.announce(file, { fileName: "SYNTHETIC-NAME-MARKER.pdf" });
    const listed = await h.service.listFiles(SESSION);
    expect(JSON.stringify(listed)).not.toContain("SYNTHETIC-NAME-MARKER");
    expect(listed.ok && listed.value.files[0]).toMatchObject({
      uploadState: "announced",
      sha256: sha256(file),
      documentType: "unclassified-bill",
      typeSource: "none",
      passwordProtected: false,
    });
  });
});
