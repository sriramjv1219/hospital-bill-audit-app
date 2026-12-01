// Step 10: the C10 facade and its wiring: the contracts shape suite over every operation, the
// registry drift check, strict input checks, deletion (W8) and the skeleton path in-process.
import path from "node:path";
import { checkWiring } from "@/contracts/server/registry/wiring";
import { entitiesOwnedBy, SESSION_KEYED_ENTITIES } from "@/contracts/server/registry/sessionKeyed";
import { newId } from "@/contracts/server/ids/newId";
import { STUB_RULE_SNAPSHOT } from "@/contracts/standins/stubSnapshot";
import { createContainer, readReaderCommand, StartupRefused } from "@/contracts/standins/container";
import { BILL_ANALYSIS } from "../../contracts/harness/operationTables";
import { shapeSuite, type OperationSpec } from "../../contracts/harness/shapeSuite";
import {
  openSession,
  processAll,
  readFixture,
  testContainer,
  upload,
  type TestContainer,
} from "../../contracts/harness/standIns";
import { pageBytes } from "../helpers";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);

let env: TestContainer;
beforeAll(async () => {
  env = await testContainer();
});
afterAll(() => env.cleanup());

shapeSuite("bill-analysis unit (C10)", (): OperationSpec[] =>
  Object.keys(BILL_ANALYSIS).map((name) => ({
    name,
    call: (input: unknown) =>
      (env.c.billAnalysis as unknown as Record<string, (i: unknown) => Promise<unknown>>)[name](
        input,
      ),
  })),
);

describe("bill-analysis facade", () => {
  it("declares exactly its registry entries, with the new children of Case (CN-8)", () => {
    expect(env.c.billAnalysis.listSessionKeyedEntities()).toEqual(entitiesOwnedBy("bill-analysis"));
    expect(checkWiring(env.c.owners).ok).toBe(true);
    const caseEntry = SESSION_KEYED_ENTITIES.find((e) => e.entity === "Case");
    expect(caseEntry?.children).toEqual(
      expect.arrayContaining(["BillDocument", "PaymentReceipt", "ImplantEvidence"]),
    );
  });

  it("checks every input with the strict schema before any work (NFR7.4)", async () => {
    const sessionId = await openSession(env.c);
    const base = {
      sessionId,
      fileId: newId("FileId"),
      pageId: newId("PageId"),
      pageNumber: 1,
      pageImage: await readFixture("skeleton-bill.pdf"),
      documentType: "final-bill",
      adapter: env.c.adapter,
    };
    expect(code(await env.c.billAnalysis.readPage({ ...base, extra: true } as never))).toBe(
      "VALIDATION_FAILED",
    );
    const { fileId: _fileId, ...withoutFile } = base;
    void _fileId;
    expect(code(await env.c.billAnalysis.readPage(withoutFile as never))).toBe("VALIDATION_FAILED");
    expect(code(await env.c.billAnalysis.readPage({ ...base, pageNumber: 0 }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(await env.c.billAnalysis.readPage(base))).toBe("OK");
  });

  it("returns no NOT_IMPLEMENTED from any operation now every group is built (Step 26)", async () => {
    const sessionId = await openSession(env.c);
    const ops = env.c.billAnalysis;
    expect(
      code(await ops.applyCaseConfirmation({ sessionId, fields: {}, extra: 1 } as never)),
    ).toBe("VALIDATION_FAILED");
    expect(code(await ops.applyCaseConfirmation({ sessionId, fields: {} } as never))).toBe(
      "NOT_FOUND",
    );
    expect(
      code(await ops.runChecksOnLabelled({ labelledBill: {}, snapshot: STUB_RULE_SNAPSHOT })),
    ).toBe("SCHEMA_VERSION_UNKNOWN");
    expect(code(await ops.consentedExtract(sessionId))).toBe("NOT_FOUND");
    expect(code(await ops.runChecks({ sessionId, snapshot: STUB_RULE_SNAPSHOT }))).toBe(
      "NOT_FOUND",
    );
    expect(code(await ops.consentedExtract("not-a-session" as never))).toBe("VALIDATION_FAILED");
    for (const name of Object.keys(BILL_ANALYSIS)) {
      const call = (ops as unknown as Record<string, (i: unknown) => Promise<unknown>>)[name];
      expect(await call.call(ops, { sessionId })).not.toMatchObject({
        error: { code: "NOT_IMPLEMENTED" },
      });
    }
  });

  it("runs the skeleton path on the real bill model and checks: lines matched, checks of the stub snapshot", async () => {
    const sessionId = await openSession(env.c);
    await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
    await processAll(env.c, sessionId);
    const lines = await env.c.billAnalysis.viewLines(sessionId);
    expect(lines.ok && lines.value.lines.map((l) => l.netAmount.value)).toEqual([
      "7500.00",
      "20.00",
      "-450.00",
      "1200.00",
    ]);
    const view = await env.c.billAnalysis.viewCase(sessionId);
    expect(view.ok && view.value.hospitalName?.value).toBe("Sample Care Hospital (synthetic)");
    // The stub snapshot names no check this unit holds, so none runs (BR6.1).
    const checks = await env.c.billAnalysis.runChecks({ sessionId, snapshot: STUB_RULE_SNAPSHOT });
    expect(checks.ok && checks.value.outcomes).toEqual([]);
    const extract = await env.c.billAnalysis.consentedExtract(sessionId);
    expect(extract.ok && extract.value.lines).toHaveLength(4);
    expect((await env.leftovers()).filter((entry) => entry.includes(path.sep))).toEqual([]); // the original was deleted once read
  });

  it("marks the fixture that fails reading as a failed page and still deletes the original", async () => {
    const sessionId = await openSession(env.c);
    await upload(env.c, sessionId, await readFixture("skeleton-bill-fail.pdf"));
    await processAll(env.c, sessionId);
    const progress = await env.c.caseProcessing.progress(sessionId);
    expect(progress).toMatchObject({ ok: true, value: { failedPages: 1, reportReady: true } });
    expect((await env.leftovers()).filter((entry) => entry.includes(path.sep))).toEqual([]); // the original was deleted once read
  });

  it("refuses a write landing after deletion starts and keeps nothing of the session (W8)", async () => {
    const sessionId = await openSession(env.c);
    const pageImage = await readFixture("skeleton-bill.pdf");
    const reading = env.c.billAnalysis.readPage({
      sessionId,
      fileId: newId("FileId"),
      pageId: newId("PageId"),
      pageNumber: 1,
      pageImage,
      documentType: "final-bill",
      adapter: env.c.adapter,
    });
    expect(await env.c.billAnalysis.deleteSessionData(sessionId)).toEqual({
      ok: true,
      value: { deleted: true },
    });
    expect(code(await reading)).toBe("SESSION_INVALID");
    expect(
      code(await env.c.billAnalysis.buildBillModel({ sessionId, snapshot: STUB_RULE_SNAPSHOT })),
    ).toBe("SESSION_INVALID");
    expect(code(await env.c.billAnalysis.viewLines(sessionId))).toBe("NOT_FOUND");
    expect(await env.c.billAnalysis.deleteSessionData(sessionId)).toEqual({
      ok: true,
      value: { deleted: true },
    });
  });

  it("keeps another session's model out of reach (NOT_FOUND)", async () => {
    const owner = await openSession(env.c);
    await upload(env.c, owner, await readFixture("skeleton-bill.pdf"));
    await processAll(env.c, owner);
    expect(code(await env.c.billAnalysis.viewCase(await openSession(env.c)))).toBe("NOT_FOUND");
  });
});

describe("container wiring of the reader (CN-10)", () => {
  const config = (profile: "reader-test" | "test") => ({
    profile,
    siteOrigin: "http://localhost:3100",
    tmpRoot: env.root,
    betaEnabled: false as const,
  });

  it("needs the reader command in the reader-test profile", () => {
    expect(() => createContainer(config("reader-test"))).toThrow(StartupRefused);
  });

  it("reads through the reader pool and the gateway in the reader-test profile", async () => {
    const fake = path.join(__dirname, "../data/fakes/fakeReader.mjs");
    process.env.FAKE_MODE = "ok";
    const c = createContainer(config("reader-test"), {
      readerCommand: [process.execPath, fake],
    });
    try {
      expect(c.adapter.name).toBe("pdfjs-text+tesseract-js");
      const sessionId = newId("SessionId");
      const read = await c.billAnalysis.readPage({
        sessionId,
        fileId: newId("FileId"),
        pageId: newId("PageId"),
        pageNumber: 1,
        pageImage: await pageBytes("photo-pharmacy-bill"),
        documentType: "pharmacy-bill",
        adapter: c.adapter,
      });
      expect(read).toMatchObject({
        ok: true,
        value: { readerName: "tesseract-js", readerVersion: "7.0.0" },
      });
    } finally {
      c.shutdown();
      delete process.env.FAKE_MODE;
    }
  });

  it("parses READER_COMMAND as a JSON list of strings", () => {
    expect(readReaderCommand('["node","reader/src/main.ts"]')).toEqual([
      "node",
      "reader/src/main.ts",
    ]);
    expect(readReaderCommand("node reader")).toBeUndefined();
    expect(readReaderCommand("[]")).toBeUndefined();
    expect(readReaderCommand(undefined)).toBeUndefined();
  });
});
