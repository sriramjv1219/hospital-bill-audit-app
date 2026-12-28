// Step 44: the sweep's counters and gauges (Step 43; NFR3.1, NFR7.3, NFR18.1, NFR18.4;
// observability-design sections 2, 3 and 7; Infrastructure Design R-10), with the real unit on the
// in-memory store under Jest's fake clock. Several "processes" are several units on the one store,
// as app processes share the session server. Synthetic sessions only.
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { readSessionPrivacyConfig } from "@/units/session-privacy/config";
import { createSessionPrivacy, type ExpiredRowRemover } from "@/units/session-privacy";
import {
  oldestNeverAttemptedAge,
  START_SURGE_ALERT,
  surgeWindowStart,
} from "@/units/session-privacy/sweep/counters";
import type { SessionStore } from "@/units/session-privacy/store/store";
import { harness, KNOWN, settle, T0, type Harness, type HarnessOptions } from "../service/harness";

const S = 1_000;
const MIN = 60 * S;

/** Another app process on the same store. */
function processOn(h: Harness) {
  const config = readSessionPrivacyConfig({ CASE_PROCESSING_TIME_SCALE: "1" }, "test", "app");
  if (!config.ok) throw new Error("config");
  return createSessionPrivacy({
    config: config.value,
    peers: h.stubs.peers,
    isKnownText: (kind, id) => KNOWN[kind] === id,
    store: h.memory,
    clock: { now: () => Date.now() },
    after: { mode: "unavailable" },
  });
}

function world(options: HarnessOptions = {}) {
  const h = harness(options);
  return {
    h,
    run: () => settle(h, h.unit.service.idleSweep.run(), 70 * S),
    lines: (event: string) => h.logs.lines().filter((line) => line.event === event),
  };
}

let w: ReturnType<typeof world>;
afterEach(() => w?.h.stop());

describe("the call minutes (observability-design section 2)", () => {
  it("100 calls with 3 failures from three processes that stop early give one line of 100 with 3 failed", async () => {
    w = world();
    const outcomes = [
      ...Array.from({ length: 97 }, () => ({ ok: true }) as const),
      { code: "INTERNAL" },
      { code: "STORE_UNAVAILABLE" },
      { code: "STORE_UNAVAILABLE" },
    ];
    // Three processes, each doing its share and then gone (nothing of it is kept in memory).
    for (let p = 0; p < 3; p += 1) {
      const proc = processOn(w.h);
      for (const outcome of outcomes.filter((_, i) => i % 3 === p)) {
        expect((await proc.routes.recordOutcome(outcome)).ok).toBe(true);
      }
    }
    w.h.jump(MIN);
    await w.run();
    expect(w.lines("session-privacy.calls")).toEqual([
      expect.objectContaining({ count: 100, failed: 3 }),
    ]);
  });

  it("does not count codes other than INTERNAL and STORE_UNAVAILABLE as failed", async () => {
    w = world();
    for (const code of ["RATE_LIMITED", "SESSION_INVALID", "VALIDATION_FAILED", "INTERNAL"]) {
      await w.h.unit.routes.recordOutcome({ code });
    }
    w.h.jump(MIN);
    await w.run();
    expect(w.lines("session-privacy.calls")).toEqual([
      expect.objectContaining({ count: 4, failed: 1 }),
    ]);
  });

  it("leaves the current minute for a later run, and after a skipped run emits both minutes", async () => {
    w = world();
    await w.h.unit.routes.recordOutcome({ ok: true });
    await w.run(); // the minute is not finished yet
    expect(w.lines("session-privacy.calls")).toHaveLength(0);
    w.h.jump(MIN);
    await w.h.unit.routes.recordOutcome({ ok: true });
    await w.h.unit.routes.recordOutcome({ code: "INTERNAL" });
    w.h.jump(MIN); // the run of this minute is skipped (no run)
    await w.run();
    expect(w.lines("session-privacy.calls").map((l) => [l.count, l.failed])).toEqual([
      [1, 0],
      [2, 1],
    ]);
  });

  it("a repeated run emits nothing twice", async () => {
    w = world();
    await w.h.unit.routes.recordOutcome({ ok: true });
    w.h.jump(MIN);
    await w.run();
    await w.run();
    await w.run();
    expect(w.lines("session-privacy.calls")).toHaveLength(1);
  });
});

describe("the start surge (observability-design section 3)", () => {
  /** `n` non-probe starts spread over minutes `from` to `to` (inclusive) after T0. */
  async function startsOver(h: Harness, n: number, from: number, to: number) {
    const minutes = to - from + 1;
    for (let i = 0; i < n; i += 1) {
      jest.setSystemTime(T0 + (from + (i % minutes)) * MIN + 1_000);
      await h.start();
    }
    jest.setSystemTime(T0 + to * MIN + 30 * S);
  }

  it("301 starts over minutes 5 to 14 raise one alert, across the 10-minute edge", async () => {
    w = world();
    await startsOver(w.h, 301, 5, 14);
    await w.run();
    expect(w.h.alerts().filter((a) => a === START_SURGE_ALERT)).toHaveLength(1);
    expect(w.h.logs.alerts().find((a) => a.event === START_SURGE_ALERT)).toMatchObject({
      count: 301,
    });
  });

  it("300 starts raise none", async () => {
    w = world();
    await startsOver(w.h, 300, 5, 14);
    await w.run();
    expect(w.h.alerts()).not.toContain(START_SURGE_ALERT);
  });

  it("does not count probe starts", async () => {
    w = world();
    await startsOver(w.h, 300, 5, 14);
    for (let i = 0; i < 20; i += 1) {
      const probe = await w.h.unit.service.startSession({ probe: true });
      expect(probe.ok).toBe(true);
    }
    await w.run();
    expect(w.h.alerts()).not.toContain(START_SURGE_ALERT);
  });

  it("raises no second alert within 10 minutes, and raises again after them", async () => {
    w = world();
    await startsOver(w.h, 310, 0, 9);
    await w.run();
    w.h.jump(MIN);
    await startsOver(w.h, 310, 10, 10);
    await w.run(); // the surge still holds, but the alert was raised a minute ago
    expect(w.h.alerts().filter((a) => a === START_SURGE_ALERT)).toHaveLength(1);
    await startsOver(w.h, 310, 20, 20);
    await w.run();
    expect(w.h.alerts().filter((a) => a === START_SURGE_ALERT)).toHaveLength(2);
  });

  it("deletes start rows older than 15 minutes", async () => {
    w = world();
    await w.h.start();
    jest.setSystemTime(T0 + 16 * MIN);
    await w.run();
    const sum = await w.h.memory.sumStarts(0);
    expect(sum).toEqual(ok(0));
  });

  it("sums the last ten minutes, the current one included", () => {
    expect(surgeWindowStart(T0 + 14 * MIN + 30 * S, 10 * MIN)).toBe(T0 + 5 * MIN);
  });
});

describe("the gauges (observability-design section 2; R-10)", () => {
  it("sends active without probe sessions, ending with the oldest never-attempted age, and ending-over-1h", async () => {
    w = world();
    const old = await w.h.start();
    // The cancel fails, so the ending stays ENDING after the run's slot has attempted it.
    w.h.stubs.cancel.behaviour = "fail";
    await w.h.memory.markEnding(old, { reason: "idle", now: Date.now() });
    w.h.jump(70 * MIN);
    await w.h.start();
    await w.h.start();
    await w.h.unit.service.startSession({ probe: true });
    await w.run();
    expect(w.lines("session-privacy.active").at(-1)).toMatchObject({ count: 2 });
    expect(w.lines("session-privacy.ending-over-1h").at(-1)).toMatchObject({ count: 1 });
    // The run's slot attempted it before the gauges were read, so no ending is never attempted.
    expect(w.lines("session-privacy.ending").at(-1)).toMatchObject({ count: 1, durationMs: 0 });
  });

  it("reports the age of the oldest ending no runner has attempted yet", async () => {
    w = world({
      // Keep the sweep's slots from taking anything, so the endings stay never attempted.
      wrap: (memory) =>
        new Proxy(memory, {
          get(target, prop, receiver) {
            if (prop === "claimNextForSweep") return async () => ok(undefined);
            const value = Reflect.get(target, prop, receiver) as unknown;
            return typeof value === "function" ? value.bind(target) : value;
          },
        }) as SessionStore,
    });
    const first = await w.h.start();
    await w.h.memory.markEnding(first, { reason: "finished", now: Date.now() });
    w.h.jump(90 * S);
    const second = await w.h.start();
    await w.h.memory.markEnding(second, { reason: "finished", now: Date.now() });
    w.h.jump(40 * S);
    await w.run();
    expect(w.lines("session-privacy.ending").at(-1)).toMatchObject({
      count: 2,
      durationMs: 130 * S,
    });
    const counts = await w.h.memory.countSessions(0);
    expect(counts.ok && oldestNeverAttemptedAge(T0 + 130 * S, counts.value)).toBe(130 * S);
    expect(oldestNeverAttemptedAge(Date.now(), { active: 0, ending: 0, endingOverHour: 0 })).toBe(
      0,
    );
  });

  it("sends expired-rows with the rows removed and the owner schemas that failed", async () => {
    const removers: ExpiredRowRemover[] = [
      { schema: "session_feedback_insights", removeExpired: async () => ok(7) },
      {
        schema: "session_findings_report",
        removeExpired: async () => fail("STORE_UNAVAILABLE", "synthetic"),
      },
      {
        schema: "session_bill_analysis",
        removeExpired: async () => {
          throw new Error("synthetic");
        },
      },
    ];
    w = world({ removers });
    await w.run();
    expect(w.lines("session-privacy.expired-rows")).toEqual([
      expect.objectContaining({ count: 7, failed: 2 }),
    ]);
  });

  it("still sends the other gauges and answers the code when one counter read fails", async () => {
    w = world({
      fault: (operation) => (operation === "takeCalls" ? "STORE_UNAVAILABLE" : undefined),
    });
    const answer = await w.run();
    expect(answer.ok).toBe(false);
    expect(w.lines("session-privacy.active")).toHaveLength(1);
    expect(w.lines("session-privacy.expired-rows")).toHaveLength(1);
    expect(w.lines("unit.failure")).toEqual([
      expect.objectContaining({ step: "session-idle-sweep", code: "STORE_UNAVAILABLE" }),
    ]);
  });

  it("writes no session ID in any line or alert", async () => {
    w = world();
    const ids: SessionId[] = [];
    for (let i = 0; i < 5; i += 1) ids.push(await w.h.start());
    for (const id of ids.slice(0, 2)) await w.h.memory.markEnding(id, { reason: "idle", now: 0 });
    await w.h.unit.routes.recordOutcome({ code: "INTERNAL" });
    w.h.jump(2 * MIN);
    await w.run();
    const raw = w.h.logs.raw();
    expect(raw).toContain("session-privacy.ending");
    for (const id of ids) expect(raw).not.toContain(id);
  });
});
