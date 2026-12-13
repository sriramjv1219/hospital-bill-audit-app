// Step 16: the renderer pool against a fake transport (security-design section 5): 2 at a time, a
// queue of 10, the 10 s wait, the warm pool replaced after each file, and the timeout kill.
import { encodeAnswer, parseRequestLine } from "@/units/test-set-quality/render/protocol";
import {
  RENDERER_LIMITS,
  RendererPool,
  type ProcessEnd,
  type RendererProcess,
  type RendererTransport,
} from "@/units/test-set-quality/render/pool";
import { syntheticPng } from "@/scripts/test-set-quality/fixtures";

const ID = (n: number) => `req_${String(n).padStart(22, "0")}`;

/** A fake renderer: answers ok after `hold` resolves, or with whatever `answer` says. */
class FakeTransport implements RendererTransport {
  spawned = 0;
  killed = 0;
  running = 0;
  maxRunning = 0;
  gate: Promise<void> = Promise.resolve();
  answer: (line: Uint8Array) => ProcessEnd = (line) => {
    const req = parseRequestLine(new TextDecoder().decode(line).trim());
    const id = req.ok ? req.value.requestId : "x";
    return {
      stdout: encodeAnswer({ requestId: id, outcome: "ok", pageCount: 1 }, syntheticPng()),
      exit: "normal",
    };
  };

  spawn(): RendererProcess {
    this.spawned += 1;
    let done = false;
    return {
      run: async (line) => {
        this.running += 1;
        this.maxRunning = Math.max(this.maxRunning, this.running);
        await this.gate;
        this.running -= 1;
        done = true;
        return this.answer(line);
      },
      kill: () => {
        this.killed += 1;
        void done;
      },
    };
  }
}

describe("the renderer pool", () => {
  it("uses the design's limits by default", () => {
    expect(RENDERER_LIMITS).toEqual({
      maxInFlight: 2,
      maxQueue: 10,
      waitMs: 10_000,
      pageLimitMs: 20_000,
      warm: 2,
    });
  });

  it("answers ok with the page count and picture", async () => {
    const pool = new RendererPool({ transport: new FakeTransport(), warm: 0 });
    const out = await pool.check(new Uint8Array([1]), ID(1));
    expect(out.ok && out.value.outcome === "ok" && out.value.pageCount).toBe(1);
  });

  it("runs at most 2 at a time and refuses the request past a queue of 10", async () => {
    const transport = new FakeTransport();
    let open!: () => void;
    transport.gate = new Promise((r) => (open = r));
    const pool = new RendererPool({ transport, warm: 0 });
    const calls = Array.from({ length: 12 }, (_, i) => pool.page(new Uint8Array([1]), 1, ID(i)));
    await new Promise((r) => setImmediate(r));
    expect(pool.waitingCount).toBe(10);
    const refused = await pool.page(new Uint8Array([1]), 1, ID(99));
    expect(refused).toEqual({
      ok: false,
      error: { code: "STORE_UNAVAILABLE", reason: "renderer queue full or wait too long" },
    });
    open();
    const results = await Promise.all(calls);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(transport.maxRunning).toBe(2);
  });

  it("answers STORE_UNAVAILABLE after a 10 s wait", async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      transport.gate = new Promise(() => undefined);
      const pool = new RendererPool({ transport, warm: 0, pageLimitMs: 60_000 });
      void pool.page(new Uint8Array([1]), 1, ID(1));
      void pool.page(new Uint8Array([1]), 1, ID(2));
      const third = pool.page(new Uint8Array([1]), 1, ID(3));
      await Promise.resolve();
      jest.advanceTimersByTime(9_999);
      expect(pool.waitingCount).toBe(1);
      jest.advanceTimersByTime(1);
      expect(await third).toEqual({
        ok: false,
        error: { code: "STORE_UNAVAILABLE", reason: "renderer queue full or wait too long" },
      });
      pool.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps a warm pool of 2, discards each renderer after one file and replaces it", async () => {
    const transport = new FakeTransport();
    const pool = new RendererPool({ transport });
    pool.start();
    expect(pool.warmCount).toBe(2);
    expect(transport.spawned).toBe(2);
    await pool.check(new Uint8Array([1]), ID(1));
    expect(transport.killed).toBe(1);
    expect(pool.warmCount).toBe(2);
    expect(transport.spawned).toBe(3);
    pool.stop();
    expect(transport.killed).toBe(3);
  });

  it("kills a renderer past the page limit and answers timeout", async () => {
    jest.useFakeTimers();
    try {
      const transport = new FakeTransport();
      transport.gate = new Promise(() => undefined);
      const pool = new RendererPool({ transport, warm: 0 });
      const out = pool.page(new Uint8Array([1]), 1, ID(1));
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(20_000);
      expect(await out).toEqual({ ok: true, value: { outcome: "timeout" } });
      expect(transport.killed).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ["memory", { exit: "memory" as const }, "memory"],
    ["a crash", { exit: "crashed" as const }, "refused"],
    ["a garbled answer", { exit: "normal" as const, garbled: true }, "refused"],
  ])("answers %s", async (_name, end, outcome) => {
    const transport = new FakeTransport();
    transport.answer = () => ({
      stdout: "garbled" in end ? new TextEncoder().encode("nonsense\n") : new Uint8Array(),
      exit: end.exit,
    });
    const pool = new RendererPool({ transport, warm: 0 });
    const out = await pool.check(new Uint8Array([1]), ID(1));
    expect(out.ok && out.value.outcome).toBe(outcome);
  });

  it("passes a renderer's own refusal on", async () => {
    const transport = new FakeTransport();
    transport.answer = (line) => {
      const req = parseRequestLine(new TextDecoder().decode(line).trim());
      return {
        stdout: encodeAnswer({ requestId: req.ok ? req.value.requestId : "x", outcome: "refused" }),
        exit: "normal",
      };
    };
    const pool = new RendererPool({ transport, warm: 0 });
    expect(await pool.check(new Uint8Array([1]), ID(1))).toEqual({
      ok: true,
      value: { outcome: "refused" },
    });
  });

  it("refuses work once stopped", async () => {
    const pool = new RendererPool({ transport: new FakeTransport(), warm: 0 });
    pool.stop();
    expect((await pool.check(new Uint8Array([1]), ID(1))).ok).toBe(false);
  });
});
