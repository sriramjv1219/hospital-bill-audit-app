// Step 8: the real reader program on generated synthetic digital PDFs: text-layer rows, values
// and confidence against the answer keys; a multi-page PDF refused; the self-check refusing a
// changed model file and a reachable socket; the private temporary folder empty (NFR7.4, NFR7.5).
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { answerKey, pageBytes, REPO_ROOT } from "../helpers";
import { runReader } from "./readerProcess.helpers";

jest.setTimeout(120_000);

type Reading = {
  readerName: string;
  legibility: number;
  headerFields: { field: string; text: string; confidence: number }[];
  dischargeSummaryFields: { field: string; text: string }[];
  lineItems: { cells: { field: string; text: string; confidence: number }[] }[];
  totals: { field: string; text: string }[];
  pageOfPage?: { current: number; total: number };
};

const DIGITAL = [
  "final-bill-p1",
  "final-bill-p2",
  "discharge-summary",
  "payment-receipt",
  "package-estimate",
  "instruction-like",
  "canary-bill",
];

describe("reader program on digital PDFs", () => {
  let readings: Reading[];
  let tmpRoot: string;

  beforeAll(async () => {
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), "hbc-reader-tmp-"));
    const pages = await Promise.all(DIGITAL.map(pageBytes));
    const run = await runReader(pages, { READER_TMP: tmpRoot });
    expect(run.hello).toEqual({ type: "hello", lockVerified: true, socketBlocked: true });
    readings = run.answers.map((a) => (a as { reading: Reading }).reading);
  });
  afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

  it.each(DIGITAL.map((id, index) => [id, index] as const))(
    "reads %s exactly as its answer key",
    async (id, index) => {
      const key = await answerKey(id);
      const reading = readings[index];
      expect(reading.readerName).toBe("pdfjs-text");
      expect(reading.legibility).toBe(1);
      expect(Object.fromEntries(reading.headerFields.map((v) => [v.field, v.text]))).toEqual(
        key.header,
      );
      expect(
        Object.fromEntries(reading.dischargeSummaryFields.map((v) => [v.field, v.text])),
      ).toEqual(key.dischargeSummary);
      expect(
        reading.lineItems.map((l) => Object.fromEntries(l.cells.map((c) => [c.field, c.text]))),
      ).toEqual(key.lines);
      expect(Object.fromEntries(reading.totals.map((v) => [v.field, v.text]))).toEqual(key.totals);
      expect(reading.pageOfPage).toEqual(key.pageOfPage);
      for (const line of reading.lineItems)
        for (const cell of line.cells) expect(cell.confidence).toBe(1);
    },
  );

  it("leaves its private temporary folder empty", () => {
    const folders = readdirSync(tmpRoot);
    for (const folder of folders) expect(readdirSync(path.join(tmpRoot, folder))).toEqual([]);
  });
});

describe("reader program refusals", () => {
  it("refuses a multi-page PDF with VALIDATION_FAILED", async () => {
    const run = await runReader([await pageBytes("final-bill-two-pages")]);
    expect(run.answers).toEqual([{ ok: false, code: "VALIDATION_FAILED" }]);
    expect(run.exitCode).toBe(0);
  });

  it("refuses to start when a pinned file differs from the lock (TS-8)", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "hbc-lock-"));
    try {
      const lock = JSON.parse(
        readFileSync(path.join(REPO_ROOT, "reader/reader-image.lock.json"), "utf8"),
      );
      lock.files[0].sha256 = "0".repeat(64);
      writeFileSync(path.join(dir, "lock.json"), JSON.stringify(lock));
      const run = await runReader([], { READER_LOCK_FILE: path.join(dir, "lock.json") });
      expect(run.hello).toMatchObject({ lockVerified: false });
      expect(run.exitCode).toBe(10);
      expect(run.stderr).toBe("LOCK_MISMATCH\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses to start when it can open an outbound socket (simulated)", async () => {
    const server = net.createServer((s) => s.end());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as net.AddressInfo;
    try {
      const run = await runReader([], { READER_SOCKET_PROBE: `127.0.0.1:${port}` });
      expect(run.hello).toMatchObject({ lockVerified: true, socketBlocked: false });
      expect(run.exitCode).toBe(11);
      expect(run.stderr).toBe("SOCKET_OPEN\n");
    } finally {
      server.close();
    }
  });
});
