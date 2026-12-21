// Step 34: document types through the service (US2.4; BR6.1, BR6.2, BR6.4, BR6.5; W6, W7 step
// 3): the suggestion at completion from PDF words and from the file name, the family's correction
// by scope, Keep, and the answers for gone files and ending sessions. Synthetic files and names.
import type { FileId, SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { captureLogs } from "../../contracts/harness/logCapture";
import {
  okRun,
  OTHER_SESSION,
  SESSION,
  setUp,
  syntheticFile,
  type Harness,
} from "../uploads/harness";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error?.code);

/** Uploads and completes a photo of the grouping key `g1`. */
async function photo(h: Harness, seed: number, fileName = `IMG_00${seed}.jpg`) {
  const fileId = await h.upload(syntheticFile("jpeg", 300, seed), { fileName });
  h.state.script = okRun(1, "", "jpeg");
  expect(code(await h.complete(fileId))).toBe("OK");
  return fileId;
}

async function pdf(h: Harness, seed: number, text = "", fileName = `scan-${seed}.pdf`) {
  const fileId = await h.upload(syntheticFile("pdf", 300, seed), {
    fileName,
    groupingKey: `p${seed}`,
  });
  h.state.script = okRun(1, text);
  expect(code(await h.complete(fileId))).toBe("OK");
  return fileId;
}

const typeOf = async (h: Harness, fileId: FileId) => {
  const r = await h.record(fileId);
  return [r?.documentType, r?.typeSource, r?.typeCorrectedByUser];
};

const setType = (h: Harness, fileId: FileId, documentType: string, scope?: string) =>
  h.service.setDocumentType({
    sessionId: SESSION,
    fileId,
    documentType,
    ...(scope ? { scope } : {}),
  });

describe("the suggestion at completion (BR6.2)", () => {
  it("takes a PDF's page-1 words before its name, and drops both", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await pdf(h, 1, "SYNTHETIC FINAL BILL", "receipt.pdf");
    expect(await typeOf(h, fileId)).toEqual(["final-bill", "pdf-words", false]);
  });

  it("falls back to the file name, and keeps IMG_0042 unclassified", async () => {
    const h = setUp();
    await h.stage();
    const named = await pdf(h, 2, "SYNTHETIC PAGE", "Advance_Receipt.pdf");
    expect(await typeOf(h, named)).toEqual(["payment-receipt", "file-name", false]);
    const camera = await photo(h, 3, "IMG_0042.jpg");
    expect(await typeOf(h, camera)).toEqual(["unclassified-bill", "none", false]);
  });

  it("gives a photo's name match to the untyped photos of its document", async () => {
    const h = setUp();
    await h.stage();
    const a = await photo(h, 4);
    const b = await photo(h, 5);
    const c = await photo(h, 6, "pharmacy bill.jpg");
    for (const f of [a, b, c]) expect((await typeOf(h, f))[0]).toBe("pharmacy-bill");
  });
});

describe("the family's correction (BR6.4)", () => {
  it("sets every photo of the document by default, as the family's choice", async () => {
    const h = setUp();
    await h.stage();
    const files = [await photo(h, 10), await photo(h, 11), await photo(h, 12)];
    expect(code(await setType(h, files[1], "interim-bill"))).toBe("OK");
    for (const f of files) expect(await typeOf(h, f)).toEqual(["interim-bill", "family", true]);
  });

  it("sets one photo only with scope file", async () => {
    const h = setUp();
    await h.stage();
    const files = [await photo(h, 13), await photo(h, 14)];
    expect(code(await setType(h, files[1], "payment-receipt", "file"))).toBe("OK");
    expect((await typeOf(h, files[0]))[0]).toBe("unclassified-bill");
    expect(await typeOf(h, files[1])).toEqual(["payment-receipt", "family", true]);
  });

  it("sets a PDF alone, and refuses scope document on a PDF", async () => {
    const h = setUp();
    await h.stage();
    const a = await pdf(h, 15);
    const b = await pdf(h, 16);
    expect(code(await setType(h, a, "estimate"))).toBe("OK");
    expect((await typeOf(h, b))[0]).toBe("unclassified-bill");
    expect(code(await setType(h, a, "final-bill", "document"))).toBe("VALIDATION_FAILED");
    expect((await typeOf(h, a))[0]).toBe("estimate");
  });

  it("refuses a type that is not on the fixed list, and an unknown scope", async () => {
    const h = setUp();
    await h.stage();
    const f = await photo(h, 17);
    expect(code(await setType(h, f, "itemised-bill"))).toBe("VALIDATION_FAILED");
    expect(code(await setType(h, f, "final-bill", "session"))).toBe("VALIDATION_FAILED");
  });

  it("answers NOT_FOUND for a removed, a refused, an unknown and another session's file", async () => {
    const h = setUp();
    await h.stage();
    const removed = await photo(h, 18);
    await h.service.removeFile({ sessionId: SESSION, fileId: removed });
    const refused = await h.upload(syntheticFile("pdf", 300, 19));
    h.state.script = okRun(61);
    await h.complete(refused);
    expect((await h.record(refused))?.uploadState).toBe("refused");
    const unknown = `fil_${"Z".repeat(22)}` as FileId;
    for (const f of [removed, refused, unknown]) {
      expect(code(await setType(h, f, "final-bill"))).toBe("NOT_FOUND");
    }
    const mine = await photo(h, 20);
    const foreign = await h.service.setDocumentType({
      sessionId: OTHER_SESSION,
      fileId: mine,
      documentType: "final-bill",
    });
    expect(code(foreign)).toBe("NOT_FOUND");
  });

  it("is never overwritten by a later suggestion (BR6.4)", async () => {
    const h = setUp();
    await h.stage();
    const first = await photo(h, 21);
    expect(code(await setType(h, first, "final-bill"))).toBe("OK");
    await photo(h, 22, "Receipt.jpg");
    expect(await typeOf(h, first)).toEqual(["final-bill", "family", true]);
  });

  it("can be set before the file is complete, and the completion keeps it", async () => {
    const h = setUp();
    await h.stage();
    const fileId = await h.upload(syntheticFile("pdf", 300, 23), { fileName: "Receipt.pdf" });
    expect(code(await setType(h, fileId, "discharge-summary"))).toBe("OK");
    h.state.script = okRun(1, "FINAL BILL");
    await h.complete(fileId);
    expect(await typeOf(h, fileId)).toEqual(["discharge-summary", "family", true]);
  });

  it("shows the new type in the file list", async () => {
    const h = setUp();
    await h.stage();
    const f = await photo(h, 24);
    await setType(h, f, "consumable-bill");
    const listed = await h.service.listFiles(SESSION);
    expect(listed.ok && listed.value.files[0]).toMatchObject({
      documentType: "consumable-bill",
      typeSource: "family",
    });
  });
});

describe("Keep and the ending session (BR6.5, BR1.1)", () => {
  it("keeps a file once and answers a second Keep the same", async () => {
    const h = setUp();
    await h.stage();
    const f = await photo(h, 30);
    await h.store.withSessionLock(SESSION, {}, async (tx) =>
      ok(
        await tx.updateFile(f, {
          notAHospitalDocument: true,
          documentType: "not-a-hospital-document",
        }),
      ),
    );
    expect(code(await h.service.keepFile({ sessionId: SESSION, fileId: f }))).toBe("OK");
    expect(code(await h.service.keepFile({ sessionId: SESSION, fileId: f }))).toBe("OK");
    expect((await h.record(f))?.keptByFamily).toBe(true);
  });

  it("answers NOT_FOUND to Keep for a removed or unknown file", async () => {
    const h = setUp();
    await h.stage();
    const f = await photo(h, 31);
    await h.service.removeFile({ sessionId: SESSION, fileId: f });
    expect(code(await h.service.keepFile({ sessionId: SESSION, fileId: f }))).toBe("NOT_FOUND");
    const unknown = await h.service.keepFile({
      sessionId: SESSION,
      fileId: `fil_${"Y".repeat(22)}` as FileId,
    });
    expect(code(unknown)).toBe("NOT_FOUND");
  });

  it("refuses a correction and Keep once the session's deletion has started", async () => {
    const h = setUp();
    await h.stage();
    const f = await photo(h, 32);
    await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.markDeletionStarted(h.clock.now());
      return ok(undefined);
    });
    expect(code(await setType(h, f, "final-bill"))).toBe("SESSION_INVALID");
    expect(code(await h.service.keepFile({ sessionId: SESSION, fileId: f }))).toBe(
      "SESSION_INVALID",
    );
  });

  it("logs the call by operation and outcome only, never a file ID or a type", async () => {
    const h = setUp();
    await h.stage();
    const f = await photo(h, 33);
    const logs = captureLogs();
    await setType(h, f, "implant-sticker");
    await h.service.keepFile({ sessionId: SESSION as SessionId, fileId: f });
    logs.stop();
    const lines = logs.lines().filter((l) => l.event === "document-intake.call");
    expect(lines.map((l) => l.intakeOperation)).toEqual(["setDocumentType", "keepFile"]);
    const text = JSON.stringify(logs.lines());
    expect(text).not.toContain(f);
    expect(text).not.toContain("implant-sticker");
  });
});
