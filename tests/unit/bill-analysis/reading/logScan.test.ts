// Step 8: canary strings planted in a synthetic page never appear in logs, metric events or
// failure reasons on any reading path: success, reader crash, hang, malformed answer, an answer
// echoing the page, an answer from an unwired reader, and a refusal (NFR8.1).
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import { newId } from "@/contracts/server/ids/newId";
import { ok } from "@/contracts/server/errors/result";
import { loadApprovedReaders } from "@/units/bill-analysis/reading/approvedReaders";
import { ReaderGateway } from "@/units/bill-analysis/reading/gateway";
import { ReaderPool } from "@/units/bill-analysis/reading/pool";
import { readPage } from "@/units/bill-analysis/reading/readPage";
import { captureLogs } from "../../contracts/harness/logCapture";
import { CANARY_VALUES, pageBytes } from "../helpers";
import { answering, FAST_READER, testParts, type TestParts } from "../deps";

jest.setTimeout(60_000);

const FAKE = path.join(__dirname, "../data/fakes/fakeReader.mjs");

function poolParts(base: TestParts, mode: string, extraEnv: Record<string, string> = {}) {
  const approved = loadApprovedReaders();
  if (!approved.ok) throw new Error("approved list invalid");
  const pool = new ReaderPool({
    command: process.execPath,
    args: [FAKE],
    name: "tesseract-js",
    size: 1,
    attemptTimeoutMs: 300,
    startTimeoutMs: 5_000,
    env: { FAKE_MODE: mode, ...extraEnv },
  });
  const gateway = ReaderGateway.create({
    tier: "reader-test",
    approved: approved.value,
    readers: ["tesseract-js"],
    engine: pool,
    retryPolicy: { ...FAST_READER, retries: 1 },
  });
  if (!gateway.ok) throw new Error(gateway.error.reason);
  return { parts: { ...base, gateway: gateway.value }, pool };
}

function scan(text: string) {
  for (const canary of CANARY_VALUES) expect(text).not.toContain(canary);
}

describe("log scan over every reading path", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "hbc-scan-"));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it.each(["ok", "crash-once", "hang", "malformed", "echo", "echo-reading", "refuse"])(
    "keeps the canaries out of logs and reasons when the reader process answers %s",
    async (mode) => {
      const logs = captureLogs();
      const base = await testParts();
      const { parts, pool } = poolParts(base, mode, {
        FAKE_STATE_FILE: path.join(dir, `${mode}-state`),
      });
      try {
        await pool.start();
        const result = await readPage(parts, {
          sessionId: newId("SessionId"),
          fileId: newId("FileId"),
          pageId: newId("PageId"),
          pageNumber: 1,
          pageImage: await pageBytes("canary-bill"),
          documentType: "final-bill",
          adapter: parts.gateway,
        });
        scan(logs.raw());
        scan(JSON.stringify(result));
      } finally {
        pool.stop();
        logs.stop();
      }
    },
  );

  it("keeps the canaries out of logs on the recorded path, where they reach the store sealed", async () => {
    const logs = captureLogs();
    try {
      const parts = await testParts();
      const sessionId = newId("SessionId");
      const pageId = newId("PageId");
      const input = {
        sessionId,
        fileId: newId("FileId"),
        pageId,
        pageNumber: 1,
        pageImage: await pageBytes("canary-bill"),
        documentType: "final-bill",
        adapter: parts.gateway,
      };
      expect((await readPage(parts, input)).ok).toBe(true);
      scan(logs.raw());
      const stored = await parts.store.getPageReading(sessionId, pageId);
      const json = JSON.stringify(stored);
      for (const restricted of [
        "Canary Patient Zeta",
        "CANARY-UHID-7791",
        "+91 90000 77791",
        "77 Canary Lane Testpur",
        "CANARY-POL-7791",
        "61 canary-age",
      ]) {
        expect(json).not.toContain(restricted);
      }
    } finally {
      logs.stop();
    }
  });

  it("keeps the canaries out of reasons when an engine answers with them in an unknown shape", async () => {
    const logs = captureLogs();
    try {
      const parts = await testParts(
        answering(async () =>
          ok({ readerName: "recorded-output", leaked: CANARY_VALUES.join(" ") }),
        ),
      );
      const result = await readPage(parts, {
        sessionId: newId("SessionId"),
        fileId: newId("FileId"),
        pageId: newId("PageId"),
        pageNumber: 1,
        pageImage: await pageBytes("canary-bill"),
        documentType: "final-bill",
        adapter: parts.gateway,
      });
      expect(result.ok).toBe(false);
      scan(logs.raw());
      scan(JSON.stringify(result));
    } finally {
      logs.stop();
    }
  });
});
