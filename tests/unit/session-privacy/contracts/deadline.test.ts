// Step 5: the request deadline (reliability-design section 2; security-design section 5).
import type { Result } from "@/contracts/types/errors";
import { Deadline, type DeadlineClock } from "@/contracts/server/deadline";
import { fail, ok } from "@/contracts/server/errors/result";
import { STORE_POLICY, type RetryPolicy } from "@/contracts/server/retry/policies";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";

/** A clock the test moves by hand, and a sleep that moves it. */
function fakeTime(start = 1_000) {
  let now = start;
  const clock: DeadlineClock = { now: () => now };
  const sleeps: number[] = [];
  const sleep = async (ms: number) => {
    sleeps.push(ms);
    now += ms;
  };
  return { clock, sleep, sleeps, advance: (ms: number) => (now += ms) };
}

const policy = (patch: Partial<RetryPolicy> = {}): RetryPolicy => ({
  ...STORE_POLICY,
  attemptTimeoutMs: 1_000,
  retries: 3,
  backoffMs: [100, 200, 400],
  retryOn: ["STORE_UNAVAILABLE"],
  ...patch,
});

let logs: CapturedLogs;
beforeEach(() => (logs = captureLogs()));
afterEach(() => logs.stop());

describe("Deadline.cappedTo (one attempt's cap; NFR3.2, review-01 R-03)", () => {
  it("ends at the smaller of now plus the limit and this deadline's end", () => {
    const t = fakeTime();
    const deadline = Deadline.after(10_000, t);
    expect(deadline.cappedTo(5_000).msLeft()).toBe(5_000);
    t.advance(7_000);
    expect(deadline.cappedTo(5_000).msLeft()).toBe(3_000);
    t.advance(3_000);
    expect(deadline.cappedTo(5_000).expired()).toBe(true);
  });

  it("refuses a negative or non-finite limit", () => {
    const deadline = Deadline.after(1_000, fakeTime());
    expect(() => deadline.cappedTo(-1)).toThrow(RangeError);
    expect(() => deadline.cappedTo(Number.NaN)).toThrow(RangeError);
  });
});

describe("Deadline", () => {
  it("counts the time left down to 0 and reports expiry", () => {
    const t = fakeTime();
    const deadline = Deadline.after(10_000, t);
    expect(deadline.msLeft()).toBe(10_000);
    t.advance(9_999);
    expect([deadline.msLeft(), deadline.expired()]).toEqual([1, false]);
    t.advance(5);
    expect([deadline.msLeft(), deadline.expired()]).toEqual([0, true]);
  });

  it("refuses a negative, fractional or too-long duration", () => {
    for (const ms of [-1, 1.5, Number.NaN, 2_147_483_648]) {
      expect(() => Deadline.after(ms)).toThrow(RangeError);
    }
    expect(() => Deadline.after(10).at(-1)).toThrow(RangeError);
  });

  it("at() gives an earlier answer time, never later than the deadline", () => {
    const t = fakeTime();
    const deadline = Deadline.after(10_000, t);
    expect(deadline.at(9_500).msLeft()).toBe(9_500);
    expect(deadline.at(20_000).msLeft()).toBe(10_000);
    t.advance(9_600);
    expect(deadline.at(9_500).expired()).toBe(true);
  });

  it("capped() gives each attempt the smaller of its limit and the time left", () => {
    const t = fakeTime();
    const deadline = Deadline.after(1_500, t);
    expect(deadline.capped(policy({ attemptTimeoutMs: 5_000 }))).toMatchObject({
      attemptTimeoutMs: 1_500,
      totalLimitMs: 1_500,
    });
    expect(deadline.capped(policy({ attemptTimeoutMs: 400, totalLimitMs: 800 }))).toMatchObject({
      attemptTimeoutMs: 400,
      totalLimitMs: 800,
    });
  });

  it("run() makes no retry whose wait and full attempt would not fit", async () => {
    const t = fakeTime();
    // 2,500 ms: attempt 1 takes 1,000; the first retry needs 100 + 1,000 and fits; the second
    // needs 200 + 1,000 with 400 left, so it is never started.
    const deadline = Deadline.after(2_500, t);
    const attempts: number[] = [];
    const answer = await deadline.run(policy(), async (): Promise<Result<number>> => {
      attempts.push(t.clock.now());
      t.advance(1_000);
      return fail("STORE_UNAVAILABLE", "synthetic");
    });
    expect(attempts).toEqual([1_000, 2_100]);
    expect(t.sleeps).toEqual([100]);
    expect(answer.ok ? "OK" : answer.error.code).toBe("STORE_UNAVAILABLE");
  });

  it("run() answers a success, stops on a code it does not retry, and applies the final code", async () => {
    const t = fakeTime();
    const deadline = Deadline.after(60_000, t);
    expect(await deadline.run(policy(), async () => ok(7))).toEqual(ok(7));
    const notRetried = jest.fn(async () => fail("NOT_FOUND", "synthetic"));
    const stopped = await deadline.run(policy(), notRetried);
    expect([notRetried.mock.calls.length, stopped.ok ? "" : stopped.error.code]).toEqual([
      1,
      "NOT_FOUND",
    ]);
    const finalled = await deadline.run(
      policy({ retries: 1, finalCode: "STORE_FAILED" }),
      async () => fail("STORE_UNAVAILABLE", "synthetic"),
    );
    expect(finalled.ok ? "" : finalled.error.code).toBe("STORE_FAILED");
  });

  it("run() makes no attempt once the deadline has passed", async () => {
    const t = fakeTime();
    const deadline = Deadline.after(100, t);
    t.advance(100);
    const attempt = jest.fn(async () => ok(1));
    const answer = await deadline.run(policy(), attempt);
    expect(attempt).not.toHaveBeenCalled();
    expect(answer.ok ? "" : answer.error.code).toBe(STORE_POLICY.timeoutCode);
  });

  it("race() answers STORE_UNAVAILABLE when the work outlasts the deadline, and a thrown attempt is INTERNAL", async () => {
    const stalled = await Deadline.after(20).race(new Promise<Result<void>>(() => undefined));
    expect(stalled.ok ? "" : stalled.error.code).toBe("STORE_UNAVAILABLE");
    const quick = await Deadline.after(1_000).race(Promise.resolve(ok("done")));
    expect(quick).toEqual(ok("done"));
    const thrown = await Deadline.after(1_000).run(policy(), async () => {
      throw new Error("synthetic fault");
    });
    expect(thrown.ok ? "" : thrown.error.code).toBe("INTERNAL");
    expect(logs.lines()).toContainEqual(expect.objectContaining({ event: "unit.fault" }));
  });
});
