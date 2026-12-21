// Step 10: document-intake stand-in behaviour (C8; BR7.1 to BR7.3, BR10.2, D-CD16, NFR8.3). Since
// document-intake code-generation Step 50 the container wires the unit, so these tests build the
// stand-in themselves over the container's temporary folders; it stays importable only by its own
// tests until Step 64.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Result } from "@/contracts/types/errors";
import type { BetaConsentId, FileId, SessionId, TestBillId } from "@/contracts/types/ids";
import type { AcceptBetaOriginalInput } from "@/contracts/types/interfaces/c6";
import { fail, ok } from "@/contracts/server/errors/result";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import type { ContainerOverrides } from "@/contracts/standins/container";
import {
  DocumentIntakeStandIn,
  MAX_FILE_BYTES,
  MAX_FILES,
} from "@/contracts/standins/documentIntake";
import { captureLogs, type CapturedLogs } from "../harness/logCapture";
import { DOCUMENT_INTAKE_STAND_IN } from "../harness/operationTables";
import { shapeSuite } from "../harness/shapeSuite";
import {
  openSession,
  readFixture,
  sha256,
  testContainer as containerFor,
  upload,
  type TestContainer,
} from "../harness/standIns";

/** A test container whose C8 is the stand-in, built here over the container's temporary folders. */
async function testContainer(
  options: Pick<ContainerOverrides, "betaEnabled" | "betaSink" | "betaConsentFor"> = {},
): Promise<TestContainer> {
  const env = await containerFor(
    options.betaEnabled !== undefined ? { betaEnabled: options.betaEnabled } : {},
  );
  const documentIntake = new DocumentIntakeStandIn({
    tempFiles: env.c.tempFiles,
    betaEnabled: options.betaEnabled ?? env.c.config.betaEnabled,
    betaSink: options.betaSink ?? env.c.testSetQuality,
    betaConsentFor: options.betaConsentFor,
  });
  return { ...env, c: { ...env.c, documentIntake } };
}

function code(result: Result<unknown>) {
  return result.ok ? "OK" : result.error.code;
}

const SYNTHETIC = new TextEncoder().encode("synthetic file bytes for an upload test");

// The shape suite over the stand-in's operations, moved here from shapeSuite.test.ts with the
// Step 50 swap.
let shapeEnv: TestContainer;
beforeAll(async () => {
  shapeEnv = await testContainer();
});
afterAll(() => shapeEnv.cleanup());
shapeSuite("document-intake stand-in (C8)", () =>
  Object.entries(DOCUMENT_INTAKE_STAND_IN).map(([name, notImplemented]) => ({
    name,
    notImplemented,
    call: (input: unknown) =>
      (shapeEnv.c.documentIntake as unknown as Record<string, (i: unknown) => Promise<unknown>>)[
        name
      ](input),
  })),
);

describe("document-intake stand-in", () => {
  let env: TestContainer;
  let logs: CapturedLogs;
  let sessionId: SessionId;

  beforeEach(async () => {
    logs = captureLogs();
    env = await testContainer();
    sessionId = await openSession(env.c);
  });
  afterEach(async () => {
    logs.stop();
    await env.cleanup();
  });

  function announce(sizeBytes: number, digest = sha256(SYNTHETIC)) {
    return env.c.documentIntake.announceFile({
      sessionId,
      fileName: "bill.pdf",
      sizeBytes,
      sha256: digest,
      mediaType: "application/pdf",
      groupingKey: "g1",
    });
  }

  async function folderFiles(): Promise<string[]> {
    const listed = await env.c.tempFiles.listFiles(sessionId);
    return listed.ok ? listed.value : ["<error>"];
  }

  describe("announceFile (FR4.4, D-CD16)", () => {
    it("returns a FileId and the 4 MiB chunk size", async () => {
      expect(await announce(SYNTHETIC.byteLength)).toEqual(
        ok({ fileId: expect.stringMatching(/^fil_/), chunkSize: CHUNK_SIZE }),
      );
    });

    it("accepts exactly 25,000,000 bytes and refuses one byte more, naming the limit", async () => {
      expect(code(await announce(MAX_FILE_BYTES))).toBe("OK");
      expect(await announce(MAX_FILE_BYTES + 1)).toEqual(
        fail("LIMIT_FILE_SIZE", "file is over the size limit", 25_000_000),
      );
    });

    it("accepts the 20th file and refuses the 21st, naming the limit", async () => {
      for (let n = 1; n <= MAX_FILES; n += 1) expect(code(await announce(10))).toBe("OK");
      expect(await announce(10)).toEqual(
        fail("LIMIT_FILES", "session already has the most files allowed", 20),
      );
    });
  });

  describe("chunks, offsets and completion (D-CD3)", () => {
    it("reports the received offset and resumes from it", async () => {
      const bytes = new Uint8Array(CHUNK_SIZE + 1000).map((_, i) => i % 251);
      const announced = await announce(bytes.byteLength, sha256(bytes));
      const fileId = (announced.ok ? announced.value.fileId : "") as FileId;
      expect(await env.c.documentIntake.receivedOffset({ sessionId, fileId })).toEqual(
        ok({ offset: 0 }),
      );
      await env.c.documentIntake.appendChunk({
        sessionId,
        fileId,
        offset: 0,
        bytes: bytes.subarray(0, CHUNK_SIZE),
      });
      const offset = await env.c.documentIntake.receivedOffset({ sessionId, fileId });
      expect(offset).toEqual(ok({ offset: CHUNK_SIZE }));
      const resumed = await env.c.documentIntake.appendChunk({
        sessionId,
        fileId,
        offset: CHUNK_SIZE,
        bytes: bytes.subarray(CHUNK_SIZE),
      });
      expect(code(resumed)).toBe("OK");
      expect(code(await env.c.documentIntake.completeFile({ sessionId, fileId }))).toBe("OK");
    });

    it("refuses a chunk at the wrong offset", async () => {
      const announced = await announce(SYNTHETIC.byteLength);
      const fileId = (announced.ok ? announced.value.fileId : "") as FileId;
      const result = await env.c.documentIntake.appendChunk({
        sessionId,
        fileId,
        offset: 5,
        bytes: SYNTHETIC,
      });
      expect(code(result)).toBe("UPLOAD_OFFSET_MISMATCH");
    });

    it("refuses a second chunk for the same offset arriving at once, so no chunk is written twice", async () => {
      const announced = await announce(SYNTHETIC.byteLength * 2);
      const fileId = (announced.ok ? announced.value.fileId : "") as FileId;
      const [a, b] = await Promise.all([
        env.c.documentIntake.appendChunk({ sessionId, fileId, offset: 0, bytes: SYNTHETIC }),
        env.c.documentIntake.appendChunk({ sessionId, fileId, offset: 0, bytes: SYNTHETIC }),
      ]);
      expect([code(a), code(b)].sort()).toEqual(["OK", "UPLOAD_OFFSET_MISMATCH"]);
      expect(await env.c.documentIntake.receivedOffset({ sessionId, fileId })).toEqual(
        ok({ offset: SYNTHETIC.byteLength }),
      );
      const folder = env.c.tempFiles.folderOf(sessionId)!;
      expect((await readFile(path.join(folder, fileId))).byteLength).toBe(SYNTHETIC.byteLength);
    });

    it("refuses a chunk that runs past the announced size", async () => {
      const announced = await announce(4);
      const fileId = (announced.ok ? announced.value.fileId : "") as FileId;
      expect(
        code(
          await env.c.documentIntake.appendChunk({
            sessionId,
            fileId,
            offset: 0,
            bytes: SYNTHETIC,
          }),
        ),
      ).toBe("VALIDATION_FAILED");
    });

    it("refuses a wrong checksum, clears the bytes and accepts the file when resent", async () => {
      const announced = await announce(SYNTHETIC.byteLength, "0".repeat(64));
      const fileId = (announced.ok ? announced.value.fileId : "") as FileId;
      await env.c.documentIntake.appendChunk({ sessionId, fileId, offset: 0, bytes: SYNTHETIC });
      expect(code(await env.c.documentIntake.completeFile({ sessionId, fileId }))).toBe(
        "CHECKSUM_MISMATCH",
      );
      expect(await env.c.documentIntake.receivedOffset({ sessionId, fileId })).toEqual(
        ok({ offset: 0 }),
      );
      expect(await folderFiles()).toEqual([]);
      const good = await upload(env.c, sessionId, SYNTHETIC);
      expect(good).toMatch(/^fil_/);
    });

    it("makes each completed file one page of type unclassified-bill, and gives its bytes back", async () => {
      const bill = await readFixture("skeleton-bill.pdf");
      const fileId = await upload(env.c, sessionId, bill);
      const pages = await env.c.documentIntake.pagesToProcess(sessionId);
      expect(pages).toEqual(
        ok([
          {
            fileId,
            pageId: expect.stringMatching(/^pag_/),
            pageNumber: 1,
            documentId: expect.stringMatching(/^doc_/),
            documentType: "unclassified-bill",
          },
        ]),
      );
      const pageId = pages.ok ? pages.value[0].pageId : ("" as never);
      expect(await env.c.documentIntake.pageImage({ sessionId, pageId })).toEqual(ok(bill));
    });

    it("answers NOT_FOUND for an unknown file and an unknown page", async () => {
      const fileId = "fil_AAAAAAAAAAAAAAAAAAAAAA" as FileId;
      expect(code(await env.c.documentIntake.receivedOffset({ sessionId, fileId }))).toBe(
        "NOT_FOUND",
      );
      expect(code(await env.c.documentIntake.completeFile({ sessionId, fileId }))).toBe(
        "NOT_FOUND",
      );
      expect(
        code(
          await env.c.documentIntake.pageImage({
            sessionId,
            pageId: "pag_AAAAAAAAAAAAAAAAAAAAAA" as never,
          }),
        ),
      ).toBe("NOT_FOUND");
    });
  });

  describe("releaseOriginal (FR2.3, BR10.2)", () => {
    it("deletes the original, is idempotent, and the page image is gone", async () => {
      const fileId = await upload(env.c, sessionId, SYNTHETIC);
      expect(await folderFiles()).toEqual([fileId]);
      expect(await env.c.documentIntake.releaseOriginal({ sessionId, fileId })).toEqual(
        ok({ deleted: true }),
      );
      expect(await env.c.documentIntake.releaseOriginal({ sessionId, fileId })).toEqual(
        ok({ deleted: true }),
      );
      expect(await folderFiles()).toEqual([]);
      expect(await env.c.documentIntake.pagesToProcess(sessionId)).toEqual(ok([]));
    });

    it("deletes the chunks of a file that never completed", async () => {
      const announced = await announce(SYNTHETIC.byteLength * 2);
      const fileId = (announced.ok ? announced.value.fileId : "") as FileId;
      await env.c.documentIntake.appendChunk({ sessionId, fileId, offset: 0, bytes: SYNTHETIC });
      await env.c.documentIntake.releaseOriginal({ sessionId, fileId });
      expect(await folderFiles()).toEqual([]);
    });
  });

  describe("releaseOriginal racing appendChunk and completeFile (R-02; BR10.2, NFR8.3)", () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** Holds the next call of a temp file store method until `open()`; `entered` resolves when it starts. */
    function holdNext(method: "append" | "deleteFile" | "read") {
      const store = env.c.tempFiles as unknown as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const original = store[method].bind(env.c.tempFiles);
      let open!: () => void;
      let markEntered!: () => void;
      const gate = new Promise<void>((resolve) => (open = resolve));
      const entered = new Promise<void>((resolve) => (markEntered = resolve));
      jest.spyOn(store, method).mockImplementationOnce(async (...args: unknown[]) => {
        markEntered();
        await gate;
        return original(...args);
      });
      return { entered, open };
    }

    async function announced(sizeBytes: number): Promise<FileId> {
      const result = await announce(sizeBytes);
      return (result.ok ? result.value.fileId : "") as FileId;
    }

    /** True once the promise has settled, checked after pending callbacks have run. */
    async function hasSettled(promise: Promise<unknown>): Promise<boolean> {
      let settled = false;
      void promise.then(() => (settled = true));
      await new Promise((resolve) => setImmediate(resolve));
      return settled;
    }

    /** The file is ORIGINAL_DELETED: offset 0, chunks refused, no page, release idempotent. */
    async function expectRemoved(fileId: FileId) {
      expect(await env.c.documentIntake.receivedOffset({ sessionId, fileId })).toEqual(
        ok({ offset: 0 }),
      );
      expect(
        code(
          await env.c.documentIntake.appendChunk({
            sessionId,
            fileId,
            offset: 0,
            bytes: SYNTHETIC,
          }),
        ),
      ).toBe("UPLOAD_OFFSET_MISMATCH");
      expect(code(await env.c.documentIntake.completeFile({ sessionId, fileId }))).toBe("OK");
      expect(await env.c.documentIntake.pagesToProcess(sessionId)).toEqual(ok([]));
      expect(await env.c.documentIntake.releaseOriginal({ sessionId, fileId })).toEqual(
        ok({ deleted: true }),
      );
      expect(await folderFiles()).toEqual([]);
      expect((await env.leftovers()).some((entry) => entry.includes(fileId))).toBe(false);
    }

    it("a removal during a chunk write waits for it, then leaves no file on disk and the file ORIGINAL_DELETED", async () => {
      const fileId = await announced(SYNTHETIC.byteLength * 2);
      const held = holdNext("append");
      const appending = env.c.documentIntake.appendChunk({
        sessionId,
        fileId,
        offset: 0,
        bytes: SYNTHETIC,
      });
      await held.entered;
      const releasing = env.c.documentIntake.releaseOriginal({ sessionId, fileId });
      expect(await hasSettled(releasing)).toBe(false); // waits for the chunk being written
      held.open();
      const [appended, released] = await Promise.all([appending, releasing]);
      expect(code(appended)).toBe("UPLOAD_OFFSET_MISMATCH");
      expect(released).toEqual(ok({ deleted: true }));
      await expectRemoved(fileId);
    });

    it("a removal during a later chunk of a partly received file also leaves nothing", async () => {
      const fileId = await announced(SYNTHETIC.byteLength * 3);
      await env.c.documentIntake.appendChunk({ sessionId, fileId, offset: 0, bytes: SYNTHETIC });
      const held = holdNext("append");
      const appending = env.c.documentIntake.appendChunk({
        sessionId,
        fileId,
        offset: SYNTHETIC.byteLength,
        bytes: SYNTHETIC,
      });
      await held.entered;
      const releasing = env.c.documentIntake.releaseOriginal({ sessionId, fileId });
      held.open();
      expect(code(await appending)).toBe("UPLOAD_OFFSET_MISMATCH");
      expect(await releasing).toEqual(ok({ deleted: true }));
      await expectRemoved(fileId);
    });

    it("refuses a chunk that arrives once the removal has started, and writes none of it", async () => {
      const fileId = await announced(SYNTHETIC.byteLength * 2);
      await env.c.documentIntake.appendChunk({ sessionId, fileId, offset: 0, bytes: SYNTHETIC });
      const held = holdNext("deleteFile");
      const releasing = env.c.documentIntake.releaseOriginal({ sessionId, fileId });
      await held.entered;
      const late = await env.c.documentIntake.appendChunk({
        sessionId,
        fileId,
        offset: SYNTHETIC.byteLength,
        bytes: SYNTHETIC,
      });
      expect(code(late)).toBe("UPLOAD_OFFSET_MISMATCH");
      held.open();
      expect(await releasing).toEqual(ok({ deleted: true }));
      await expectRemoved(fileId);
    });

    it("builds no page when a removal happens while completeFile reads the bytes", async () => {
      const fileId = await announced(SYNTHETIC.byteLength);
      await env.c.documentIntake.appendChunk({ sessionId, fileId, offset: 0, bytes: SYNTHETIC });
      const held = holdNext("read");
      const completing = env.c.documentIntake.completeFile({ sessionId, fileId });
      await held.entered;
      expect(await env.c.documentIntake.releaseOriginal({ sessionId, fileId })).toEqual(
        ok({ deleted: true }),
      );
      held.open();
      expect(code(await completing)).toBe("OK");
      await expectRemoved(fileId);
    });

    it("joins two removals at the same time into one release", async () => {
      const fileId = await upload(env.c, sessionId, SYNTHETIC);
      const deletes = jest.spyOn(env.c.tempFiles, "deleteFile");
      const [a, b] = await Promise.all([
        env.c.documentIntake.releaseOriginal({ sessionId, fileId }),
        env.c.documentIntake.releaseOriginal({ sessionId, fileId }),
      ]);
      expect([a, b]).toEqual([ok({ deleted: true }), ok({ deleted: true })]);
      expect(deletes).toHaveBeenCalledTimes(1);
      expect(await folderFiles()).toEqual([]);
    });

    it("keeps the file when the removal fails, so a later removal can still delete it", async () => {
      const fileId = await upload(env.c, sessionId, SYNTHETIC);
      jest
        .spyOn(env.c.tempFiles, "deleteFile")
        .mockResolvedValueOnce(fail("STORE_UNAVAILABLE", "synthetic disk failure"));
      expect(code(await env.c.documentIntake.releaseOriginal({ sessionId, fileId }))).toBe(
        "STORE_UNAVAILABLE",
      );
      expect(await folderFiles()).toEqual([fileId]);
      expect(await env.c.documentIntake.releaseOriginal({ sessionId, fileId })).toEqual(
        ok({ deleted: true }),
      );
      expect(await folderFiles()).toEqual([]);
    });
  });

  describe("beta hand-over (BR7.1 to BR7.3)", () => {
    const betaConsentId = "bcn_AAAAAAAAAAAAAAAAAAAAAA" as BetaConsentId;

    async function withSink(
      betaEnabled: boolean,
      answer: Result<{ testBillId: TestBillId; referenceCode: string }>,
    ) {
      await env.cleanup();
      const received: AcceptBetaOriginalInput[] = [];
      env = await testContainer({
        betaEnabled,
        betaConsentFor: () => betaConsentId,
        betaSink: { acceptBetaOriginal: async (input) => (received.push(input), answer) },
      });
      sessionId = await openSession(env.c);
      const fileId = await upload(env.c, sessionId, SYNTHETIC);
      const released = await env.c.documentIntake.releaseOriginal({ sessionId, fileId });
      return { received, released };
    }

    it("hands the original over when the beta is on and the session has beta consent, then deletes it", async () => {
      const { received, released } = await withSink(
        true,
        ok({ testBillId: "tbl_AAAAAAAAAAAAAAAAAAAAAA" as TestBillId, referenceCode: "SYNTH12345" }),
      );
      expect(received).toEqual([
        { file: SYNTHETIC, documentType: "unclassified-bill", betaConsentId },
      ]);
      expect(released).toEqual(ok({ deleted: true }));
      expect(await folderFiles()).toEqual([]);
    });

    it("never calls the sink when the beta is off", async () => {
      const { received } = await withSink(
        false,
        ok({ testBillId: "tbl_AAAAAAAAAAAAAAAAAAAAAA" as TestBillId, referenceCode: "SYNTH12345" }),
      );
      expect(received).toEqual([]);
      expect(await folderFiles()).toEqual([]);
    });

    it("deletes the original anyway and raises an alert when the hand-over fails", async () => {
      const { received, released } = await withSink(
        true,
        fail("VALIDATION_FAILED", "synthetic refusal"),
      );
      expect(received).toHaveLength(1);
      expect(released).toEqual(ok({ deleted: true }));
      expect(await folderFiles()).toEqual([]);
      expect(logs.alerts()).toEqual([
        expect.objectContaining({ event: "alert.beta-handover-failed" }),
      ]);
    });

    it("wires no sink in the default skeleton container", () => {
      expect(env.c.config.betaEnabled).toBe(false);
    });
  });

  describe("checklist and deletion", () => {
    it("returns an empty checklist", async () => {
      expect(await env.c.documentIntake.checklist(sessionId)).toEqual(
        ok({ present: [], missing: [], optional: [], pagePrompts: [] }),
      );
    });

    it("deletes the session folder and records, is idempotent, and refuses later writes", async () => {
      const fileId = await upload(env.c, sessionId, SYNTHETIC);
      expect(await env.c.documentIntake.deleteSessionData(sessionId)).toEqual(
        ok({ deleted: true }),
      );
      expect(await env.c.documentIntake.deleteSessionData(sessionId)).toEqual(
        ok({ deleted: true }),
      );
      expect(await env.c.tempFiles.folderExists(sessionId)).toBe(false);
      expect(await env.leftovers()).toEqual([]);
      expect(code(await env.c.documentIntake.receivedOffset({ sessionId, fileId }))).toBe(
        "NOT_FOUND",
      );
      expect(code(await announce(10))).toBe("SESSION_INVALID");
      expect(
        code(
          await env.c.documentIntake.appendChunk({
            sessionId,
            fileId,
            offset: 0,
            bytes: SYNTHETIC,
          }),
        ),
      ).toBe("SESSION_INVALID");
    });

    it("lists its two registry entities", () => {
      expect(env.c.documentIntake.listSessionKeyedEntities()).toEqual([
        "UploadedFile",
        "DocumentChecklist",
      ]);
    });
  });
});
