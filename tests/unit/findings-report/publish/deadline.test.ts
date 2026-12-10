// The build deadline's call rules (findings-report plan Step 16; security-design section 10).
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import { CALL_LIMIT_MS, Deadline, systemClock } from "@/units/findings-report/publish/deadline";
import { captureLogs } from "@/tests/unit/contracts/harness/logCapture";
import { FakeClock } from "@/tests/unit/findings-report/publish/fakeStore";

let clock: FakeClock;
beforeEach(() => {
  clock = new FakeClock();
});
afterEach(() => clock.stop());

const unavailable = (): Result<number> => fail("STORE_UNAVAILABLE", "down");

describe("Deadline", () => {
  it("answers a quick call at once", async () => {
    const d = new Deadline(clock, clock.now() + 50_000);
    expect(await d.call(async () => ok(7))).toEqual(ok(7));
  });

  it("times a call out at 5 s and retries it after 100, 200 and 400 ms", async () => {
    const d = new Deadline(clock, clock.now() + 50_000);
    let calls = 0;
    const start = clock.now();
    const r = await d.call(() => {
      calls += 1;
      return new Promise<Result<number>>(() => {});
    });
    expect(!r.ok && r.error.code).toBe("STORE_UNAVAILABLE");
    expect(calls).toBe(4);
    expect(clock.now() - start).toBe(4 * CALL_LIMIT_MS + 100 + 200 + 400);
  });

  it("retries only while the wait and one more full attempt fit", async () => {
    const d = new Deadline(clock, clock.now() + 5_050);
    let calls = 0;
    const r = await d.call(async () => {
      calls += 1;
      return unavailable();
    });
    expect(!r.ok && r.error.code).toBe("STORE_UNAVAILABLE");
    expect(calls).toBe(1);
  });

  it("gives a call no more than the time left", async () => {
    const d = new Deadline(clock, clock.now() + 1_000);
    const start = clock.now();
    await d.call(() => new Promise<Result<number>>(() => {}));
    expect(clock.now() - start).toBe(1_000);
    expect(d.passed()).toBe(true);
    expect(await d.call(async () => ok(1))).toMatchObject({ ok: false });
  });

  it("returns other failures at once and turns a thrown fault into INTERNAL", async () => {
    const d = new Deadline(clock, clock.now() + 50_000);
    let calls = 0;
    const r = await d.call(async () => {
      calls += 1;
      return fail("VALIDATION_FAILED", "no");
    });
    expect([!r.ok && r.error.code, calls]).toEqual(["VALIDATION_FAILED", 1]);
    const logs = captureLogs();
    try {
      const thrown = await d.call(async () => {
        throw new Error("boom");
      });
      expect(!thrown.ok && thrown.error.code).toBe("INTERNAL");
      expect(logs.lines()[0]).toMatchObject({ event: "unit.fault", step: "store-call" });
    } finally {
      logs.stop();
    }
  });

  it("succeeds on a retry after one unavailable answer", async () => {
    const d = new Deadline(clock, clock.now() + 50_000);
    let calls = 0;
    const r = await d.call(async () => (++calls === 1 ? unavailable() : ok(3)));
    expect(r).toEqual(ok(3));
  });
});

describe("systemClock", () => {
  it("sleeps on real time and never fires once aborted", async () => {
    const before = systemClock.now();
    await systemClock.sleep(5);
    expect(systemClock.now()).toBeGreaterThanOrEqual(before);
    const abort = new AbortController();
    let fired = false;
    void systemClock.sleep(5, abort.signal).then(() => (fired = true));
    abort.abort();
    await systemClock.sleep(20);
    expect(fired).toBe(false);
  });
});
