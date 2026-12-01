// Step 6: the reader pool with a fake reader process that crashes, hangs, answers badly or
// reports an open socket (security-design.md section 2; NFR3.1, NFR7.5).
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ReaderPool, type PoolOptions } from "@/units/bill-analysis/reading/pool";
import { captureLogs } from "../../contracts/harness/logCapture";

jest.setTimeout(30_000);

const FAKE = path.join(__dirname, "fakes/fakeReader.mjs");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const page = { pageImage: PNG, pageNumber: 3, documentType: "final-bill" };
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);
const pidOf = (r: { ok: boolean; value?: unknown }) =>
  r.ok
    ? (r.value as { headerFields: { field: string; text: string }[] }).headerFields.find(
        (f) => f.field === "pid",
      )?.text
    : undefined;

const pools: ReaderPool[] = [];
async function pool(
  mode: string,
  options: Partial<PoolOptions> = {},
  env: Record<string, string> = {},
) {
  const p = new ReaderPool({
    command: process.execPath,
    args: [FAKE],
    name: "tesseract-js",
    size: 2,
    attemptTimeoutMs: 1_000,
    startTimeoutMs: 5_000,
    env: { FAKE_MODE: mode, ...env },
    ...options,
  });
  pools.push(p);
  return p;
}
afterEach(() => {
  for (const p of pools.splice(0)) p.stop();
});

describe("reader pool", () => {
  it("starts its processes and reads one page each at a time", async () => {
    const p = await pool("ok");
    expect(code(await p.start())).toBe("OK");
    expect(p.processCount()).toBe(2);
    expect(p.isHealthy()).toBe(true);
    const read = await p.readPage(page);
    expect(read.ok && (read.value as { pageNumber: number }).pageNumber).toBe(3);
  });

  it("queues pages when every process is busy", async () => {
    const p = await pool("ok", { size: 1 });
    await p.start();
    const results = await Promise.all([p.readPage(page), p.readPage(page), p.readPage(page)]);
    expect(results.map(code)).toEqual(["OK", "OK", "OK"]);
  });

  it("replaces a process that crashes mid-page; the attempt fails and the pool stays full", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hbc-pool-"));
    try {
      const p = await pool(
        "crash-once",
        { size: 1 },
        { FAKE_STATE_FILE: path.join(dir, "crashed") },
      );
      await p.start();
      expect(code(await p.readPage(page))).toBe("SERVICE_UNAVAILABLE");
      expect(p.processCount()).toBe(1);
      expect(code(await p.readPage(page))).toBe("OK");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("replaces a process that hangs past the attempt limit (READ_TIMEOUT)", async () => {
    const logs = captureLogs();
    try {
      const p = await pool("hang", { size: 1, attemptTimeoutMs: 200 });
      await p.start();
      expect(code(await p.readPage(page))).toBe("READ_TIMEOUT");
      expect(p.processCount()).toBe(1);
      expect(logs.lines().some((l) => l.event === "reader.pool.process-replaced")).toBe(true);
    } finally {
      logs.stop();
    }
  });

  it("replaces a process that answers badly (INTERNAL)", async () => {
    const p = await pool("malformed", { size: 1 });
    await p.start();
    expect(code(await p.readPage(page))).toBe("INTERNAL");
    expect(p.processCount()).toBe(1);
  });

  it("keeps a process that refuses a page (READ_REJECTED)", async () => {
    const p = await pool("refuse", { size: 1 });
    await p.start();
    expect(code(await p.readPage(page))).toBe("READ_REJECTED");
    expect(p.processCount()).toBe(1);
  });

  it("recycles a process after its page limit, starting the replacement first", async () => {
    const p = await pool("ok", { size: 1, pagesPerProcess: 2 });
    await p.start();
    const first = pidOf(await p.readPage(page));
    const second = pidOf(await p.readPage(page));
    const third = pidOf(await p.readPage(page));
    expect(first).toBe(second);
    expect(third).not.toBe(first);
    expect(p.processCount()).toBe(1);
  });

  it("refuses a process whose self-check can open a socket, and is unhealthy when none starts", async () => {
    const logs = captureLogs();
    try {
      const p = await pool("socket-open");
      expect(code(await p.start())).toBe("SERVICE_UNAVAILABLE");
      expect(p.isHealthy()).toBe(false);
      expect(code(await p.readPage(page))).toBe("SERVICE_UNAVAILABLE");
      expect(logs.lines().some((l) => l.event === "reader.pool.unhealthy")).toBe(true);
    } finally {
      logs.stop();
    }
  });

  it("is unhealthy when the reader program cannot start at all", async () => {
    const p = await pool("no-start");
    expect(code(await p.start())).toBe("SERVICE_UNAVAILABLE");
    const missing = await pool("ok", { command: path.join(os.tmpdir(), "no-such-reader-program") });
    expect(code(await missing.start())).toBe("SERVICE_UNAVAILABLE");
  });

  it("reads on an idle process only when asked for the probe, never queueing", async () => {
    const p = await pool("hang", { size: 1, attemptTimeoutMs: 300 });
    await p.start();
    expect(p.hasIdle()).toBe(true);
    const busy = p.readPage(page);
    expect(p.hasIdle()).toBe(false);
    expect(code(await p.readOnIdle(page))).toBe("SERVICE_UNAVAILABLE");
    await busy;
  });

  it("passes the reader none of the worker's environment, such as identifier keys", async () => {
    process.env.IDENTIFIER_KEYS = "[]";
    try {
      const p = await pool("ok", { size: 1 });
      await p.start();
      const read = await p.readPage(page);
      const saw =
        read.ok &&
        (read.value as { headerFields: { field: string; text: string }[] }).headerFields.find(
          (f) => f.field === "sawKeys",
        )?.text;
      expect(saw).toBe("false");
    } finally {
      delete process.env.IDENTIFIER_KEYS;
    }
  });

  it("refuses pages once stopped", async () => {
    const p = await pool("ok", { size: 1 });
    await p.start();
    p.stop();
    expect(code(await p.readPage(page))).toBe("SERVICE_UNAVAILABLE");
    expect(p.isHealthy()).toBe(false);
  });
});
