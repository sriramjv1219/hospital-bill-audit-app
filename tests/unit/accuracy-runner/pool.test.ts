// The runner's reader pool (accuracy-runner plan Step 10), with a small fake reader process that
// answers, crashes, hangs or writes garbage on command. Every page is made-up text, and every
// scratch folder is under the OS temp folder.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setLogDestination } from "@/contracts/server/log/logger";
import type { RetryPolicy } from "@/contracts/server/retry/policies";
import { createBillAnalysisAccuracy } from "@/units/bill-analysis";
import {
  AccuracyReaderPool,
  ATTEMPT_TIMEOUT_MS,
  DEFAULT_POOL_SIZE,
  PAGES_PER_PROCESS,
  type PoolOptions,
} from "@/units/accuracy-runner/runner/reading/pool";
import { readBill } from "@/units/accuracy-runner/runner/reading/readBill";
import {
  FrameReader,
  decodeAnswer,
  encodeRequest,
  isHealthyHello,
} from "@/units/accuracy-runner/runner/reading/channel";
import { registerAccuracyLabels } from "@/units/accuracy-runner/shared/logLabels";

jest.setTimeout(60_000);

const FAKE = path.resolve(__dirname, "../../fixtures/synthetic/accuracy-runner/fake-reader.mjs");
const CANARY = "CANARY-POOL-8812";

let scratchRoot: string;
let pool: AccuracyReaderPool | undefined;
let lines: string[];

beforeAll(() => registerAccuracyLabels());
beforeEach(async () => {
  scratchRoot = await mkdtemp(path.join(os.tmpdir(), "accuracy-pool-"));
  lines = [];
  setLogDestination({ write: (line: string) => void lines.push(line) } as never);
});
afterEach(async () => {
  pool?.stop();
  pool = undefined;
  setLogDestination(undefined);
  await rm(scratchRoot, { recursive: true, force: true });
});

async function start(over: Partial<PoolOptions> = {}): Promise<AccuracyReaderPool> {
  pool = new AccuracyReaderPool({
    command: process.execPath,
    args: [FAKE],
    name: "fake-reader",
    scratchRoot,
    size: 1,
    attemptTimeoutMs: 5_000,
    startTimeoutMs: 10_000,
    ...over,
  });
  const started = await pool.start();
  if (!started.ok) throw new Error(started.error.code);
  return pool;
}

const page = (text: string, pageNumber = 1) => ({
  pageImage: new Uint8Array(Buffer.from(text)),
  pageNumber,
  documentType: "final-bill",
});

type Answer = { pid: number; pages: number; pageNumber: number; text: string };
async function read(p: AccuracyReaderPool, text: string, pageNumber = 1) {
  const result = await p.readPage(page(text, pageNumber));
  if (!result.ok) return result;
  return { ok: true as const, value: result.value as Answer };
}

describe("reader pool", () => {
  it("has the plan's defaults: 4 processes, 200 pages, 120 s", () => {
    expect([DEFAULT_POOL_SIZE, PAGES_PER_PROCESS, ATTEMPT_TIMEOUT_MS]).toEqual([4, 200, 120_000]);
  });

  it("reads a page and clears the process's scratch folder after it", async () => {
    const p = await start();
    const answer = await read(p, "synthetic page");
    expect(answer).toMatchObject({ ok: true, value: { text: "synthetic page" } });
    for (const dir of await readdir(scratchRoot)) {
      expect(await readdir(path.join(scratchRoot, dir))).toEqual([]);
    }
  });

  it("keeps the reader's own temp area folder and clears its files after each page", async () => {
    const p = await start({ env: { FAKE_TEMP_AREA: "1" } });
    const pids: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const a = await read(p, `page ${i}`);
      if (!a.ok) throw new Error("read failed");
      pids.push(a.value.pid);
    }
    expect(new Set(pids).size).toBe(1);
    expect(p.replacements).toBe(0);
    const [slot] = await readdir(scratchRoot);
    const [area] = await readdir(path.join(scratchRoot, slot));
    expect(area).toMatch(/^reader-/);
    expect(await readdir(path.join(scratchRoot, slot, area))).toEqual([]);
  });

  it("recycles a process after its page limit", async () => {
    const p = await start({ pagesPerProcess: 2 });
    const pids: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const a = await read(p, `page ${i}`);
      if (!a.ok) throw new Error("read failed");
      pids.push(a.value.pid);
    }
    expect(new Set(pids).size).toBe(3);
    expect(pids[0]).toBe(pids[1]);
    expect(pids[1]).not.toBe(pids[2]);
    expect(p.replacements).toBe(2);
    expect(p.processCount()).toBe(1);
  });

  it("replaces a process after a crash", async () => {
    const p = await start();
    const first = await read(p, "page one");
    const crashed = await p.readPage(page("crash now"));
    expect(crashed).toMatchObject({ ok: false, error: { code: "SERVICE_UNAVAILABLE" } });
    const after = await read(p, "page two");
    if (!first.ok || !after.ok) throw new Error("read failed");
    expect(after.value.pid).not.toBe(first.value.pid);
    expect(p.replacements).toBe(1);
  });

  it("replaces a process after a timeout", async () => {
    const p = await start({ attemptTimeoutMs: 300 });
    const hung = await p.readPage(page("hang here"));
    expect(hung).toMatchObject({ ok: false, error: { code: "READ_TIMEOUT" } });
    expect(await read(p, "page after")).toMatchObject({ ok: true });
    expect(p.replacements).toBe(1);
  });

  it("replaces a process after a malformed answer", async () => {
    const p = await start();
    expect(await p.readPage(page("garbage"))).toMatchObject({
      ok: false,
      error: { code: "INTERNAL" },
    });
    expect(await read(p, "page after")).toMatchObject({ ok: true });
  });

  it("passes on a reader's refusal as READ_REJECTED without replacing the process", async () => {
    const p = await start();
    expect(await p.readPage(page("refuse"))).toMatchObject({
      ok: false,
      error: { code: "READ_REJECTED" },
    });
    expect(p.replacements).toBe(0);
  });

  it("refuses a process whose self-check fails", async () => {
    pool = new AccuracyReaderPool({
      command: process.execPath,
      args: [FAKE],
      name: "fake-reader",
      scratchRoot,
      size: 2,
      env: { FAKE_HELLO: "bad" },
      startTimeoutMs: 10_000,
    });
    expect(await pool.start()).toMatchObject({ ok: false, error: { code: "SERVICE_UNAVAILABLE" } });
    expect(pool.processCount()).toBe(0);
    expect(await pool.readPage(page("x"))).toMatchObject({ ok: false });
  });

  it("never logs what the reader writes to standard error", async () => {
    const p = await start();
    expect(await read(p, `stderr ${CANARY}`)).toMatchObject({ ok: true });
    expect(await p.readPage(page(`crash ${CANARY}`))).toMatchObject({ ok: false });
    expect(lines.join("\n")).not.toContain(CANARY);
    expect(lines.join("\n")).toContain("reader.pool.process-replaced");
  });

  it("shares pages between processes and queues when all are busy", async () => {
    const p = await start({ size: 2, env: { FAKE_DELAY_MS: "100" } });
    const answers = await Promise.all([1, 2, 3, 4].map((n) => read(p, `page ${n}`, n)));
    const pids = answers.map((a) => (a.ok ? a.value.pid : 0));
    expect(new Set(pids).size).toBe(2);
    expect(answers.map((a) => (a.ok ? a.value.pageNumber : 0))).toEqual([1, 2, 3, 4]);
  });
});

describe("retries and page order behind the gateway", () => {
  const FAST: RetryPolicy = {
    name: "bill-reader",
    attemptTimeoutMs: 5_000,
    retries: 3,
    backoffMs: [1, 1, 1],
    jitterMs: 0,
    timeoutCode: "READ_TIMEOUT",
    retryOn: ["READ_TIMEOUT", "SERVICE_UNAVAILABLE", "INTERNAL"],
  };
  const reading = (n: number) => ({
    readerName: "recorded-output",
    readerVersion: "1",
    pageNumber: n,
    legibility: 0.9,
    headerFields: [],
    lineItems: [
      {
        cells: [
          {
            field: "code",
            text: `L${n}`,
            confidence: 0.9,
            position: { page: 1, box: { x: 0, y: 0, w: 1, h: 0.1 } },
          },
        ],
        position: { page: 1, box: { x: 0, y: 0, w: 1, h: 0.1 } },
      },
    ],
    totals: [],
    dischargeSummaryFields: [],
    unreadLines: [],
  });
  const pdf = (n: number) => ({
    pageNumber: n,
    file: `pages/page-0${n}.pdf`,
    bytes: new Uint8Array(Buffer.from(`%PDF-1.4 page ${n}`)),
  });

  function unit(engine: { name: string; readPage: (i: never) => Promise<unknown> }) {
    const made = createBillAnalysisAccuracy({
      engine: engine as never,
      readers: ["recorded-output"],
      tier: "code-tests",
      retryPolicy: FAST,
    });
    if (!made.ok) throw new Error(made.error.code);
    return made.value;
  }

  it("retries a page up to three times, then the bill is reader-failed", async () => {
    let calls = 0;
    const u = unit({
      name: "x",
      readPage: async () => {
        calls += 1;
        return { ok: false, error: { code: "READ_TIMEOUT", message: "slow" } };
      },
    });
    expect(await readBill(u, [pdf(1)])).toEqual({ ok: false, reason: "reader-failed" });
    expect(calls).toBe(4);
  });

  it("succeeds when a retry succeeds", async () => {
    let calls = 0;
    const u = unit({
      name: "x",
      readPage: async (i: { pageNumber: number }) =>
        ++calls < 3
          ? { ok: false, error: { code: "SERVICE_UNAVAILABLE", message: "x" } }
          : { ok: true, value: reading(i.pageNumber) },
    });
    expect(await readBill(u, [pdf(1)])).toMatchObject({
      ok: true,
      pages: [[[{ field: "code", text: "L1" }]]],
    });
  });

  it("reads the pages in parallel and puts them back into page order", async () => {
    const started: number[] = [];
    const u = unit({
      name: "x",
      readPage: async (i: { pageNumber: number }) => {
        started.push(i.pageNumber);
        await new Promise((r) => setTimeout(r, (4 - i.pageNumber) * 30));
        return { ok: true, value: reading(i.pageNumber) };
      },
    });
    const result = await readBill(u, [pdf(3), pdf(1), pdf(2)]);
    expect(started).toHaveLength(3);
    expect(result).toMatchObject({
      ok: true,
      pages: [[[{ text: "L1" }]], [[{ text: "L2" }]], [[{ text: "L3" }]]],
    });
  });
});

describe("reader channel", () => {
  it("frames a request and splits answers, refusing an oversized frame", () => {
    const frame = encodeRequest(2, "final-bill", new Uint8Array([1, 2, 3]));
    expect(frame.readUInt32BE(0)).toBe(frame.length - 4);
    const reader = new FrameReader();
    const payload = Buffer.from(
      JSON.stringify({ type: "hello", lockVerified: true, socketBlocked: true }),
    );
    const answer = Buffer.alloc(4 + payload.length);
    answer.writeUInt32BE(payload.length, 0);
    payload.copy(answer, 4);
    const frames = reader.push(answer.subarray(0, 3));
    expect(frames).toEqual([]);
    const rest = reader.push(answer.subarray(3));
    if (rest === "malformed") throw new Error("malformed");
    const decoded = decodeAnswer(rest[0]);
    expect(decoded !== "malformed" && isHealthyHello(decoded)).toBe(true);
    const big = Buffer.alloc(4);
    big.writeUInt32BE(0xffffffff, 0);
    expect(new FrameReader().push(big)).toBe("malformed");
    expect(decodeAnswer(Buffer.from("[1]"))).toBe("malformed");
    expect(decodeAnswer(Buffer.from("not json"))).toBe("malformed");
  });
});
