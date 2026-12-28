// Step 34: the idle sweep (W10, W14 steps 1 to 3; BR5.3 to BR5.7, BR6.4, BR6.6, BR6.7; NFR1.6,
// NFR3.4 to NFR3.7, NFR3.13, NFR14.3, NFR14.4; NFR Design R-01, R-10, R-15, R-16), with the
// in-memory store, Jest's fake clock and stub case-processing and owners. Synthetic sessions only.
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { PreparationStatus } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { IDLE_SWEEP_NAME, type SweepRunReport } from "@/units/session-privacy";
import { slotPlan } from "@/units/session-privacy/sweep/slots";
import type { ExpiredRowRemover } from "@/units/session-privacy/sweep/housekeeping";
import type { InMemorySessionStore } from "@/units/session-privacy/store/inMemoryStore";
import type { SessionStore } from "@/units/session-privacy/store/store";
import { harness, settle, T0, type Harness, type HarnessOptions } from "../service/harness";

const S = 1_000;
const MIN = 60 * S;

type PrepAnswer = (sessionId: SessionId, call: number) => Promise<Result<PreparationStatus>>;

/** A world with the sweep's reports collected and per-session `preparationStatus` answers. */
function world(options: HarnessOptions = {}) {
  const reports: SweepRunReport[] = [];
  const h = harness({ ...options, onSweepReport: (r) => reports.push(r) });
  const prepCalls = new Map<SessionId, number>();
  let prep: PrepAnswer = async () => ok({ preparing: false });
  const cp = h.stubs.peers.caseProcessing as {
    preparationStatus: (id: SessionId) => Promise<Result<PreparationStatus>>;
  };
  cp.preparationStatus = (sessionId: SessionId) => {
    const n = (prepCalls.get(sessionId) ?? 0) + 1;
    prepCalls.set(sessionId, n);
    return prep(sessionId, n);
  };
  return {
    h,
    reports,
    prepCalls,
    setPrep(answer: PrepAnswer) {
      prep = answer;
    },
    /** Runs one sweep run to its end on the fake clock. */
    async run(signal?: AbortSignal) {
      return settle(h, h.unit.service.idleSweep.run(signal), 70 * S);
    },
    lastReport(): SweepRunReport {
      const report = reports.at(-1);
      if (!report) throw new Error("no sweep run reported");
      return report;
    },
  };
}

async function stateOf(memory: InMemorySessionStore, sessionId: SessionId) {
  const read = await memory.readSession(sessionId);
  if (!read.ok) throw new Error(read.error.code);
  return read.value?.session.state ?? "ENDED";
}

/** An ENDING session without a claim, as the marking pass or an over-idle request leaves it. */
async function endingSession(h: Harness, reason: "idle" | "discarded" = "idle") {
  const sessionId = await h.start();
  const marked = await h.memory.markEnding(sessionId, { reason, now: Date.now() });
  if (!marked.ok || marked.value.kind !== "marked") throw new Error("markEnding");
  return sessionId;
}

/** Wraps the store so a test sees every `claimNextForSweep` call and what it answered. */
function claimSpy() {
  const calls: { at: number; neverAttemptedOnly: boolean; claimed?: SessionId }[] = [];
  const wrap = (memory: InMemorySessionStore): SessionStore =>
    new Proxy(memory, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver) as unknown;
        if (prop !== "claimNextForSweep" || typeof value !== "function") {
          return typeof value === "function" ? value.bind(target) : value;
        }
        return async (input: Parameters<SessionStore["claimNextForSweep"]>[0]) => {
          const answer = await memory.claimNextForSweep(input);
          calls.push({
            at: Date.now(),
            neverAttemptedOnly: input.neverAttemptedOnly,
            ...(answer.ok && answer.value ? { claimed: answer.value.sessionId } : {}),
          });
          return answer;
        };
      },
    });
  return { calls, wrap };
}

const iso = (ms: number) => new Date(ms).toISOString();

describe("the idle sweep (W10)", () => {
  let w: ReturnType<typeof world>;
  afterEach(() => w?.h.stop());

  it("is the C7 job session-idle-sweep every 60 s, and answers how many sessions it processed", async () => {
    w = world();
    const job = w.h.unit.service.idleSweep;
    expect({ name: job.name, intervalSeconds: job.intervalSeconds }).toEqual({
      name: IDLE_SWEEP_NAME,
      intervalSeconds: 60,
    });
    expect(await w.run()).toEqual(ok({ processed: 0 }));
    const sessionId = await w.h.start();
    w.h.jump(31 * MIN);
    expect(await w.run()).toEqual(ok({ processed: 1 }));
    expect(await stateOf(w.h.memory, sessionId)).toBe("ENDED");
    const sweepLine = w.h.logs.lines().find((line) => line.event === "session.sweep");
    expect(sweepLine).toMatchObject({ processed: 0 });
    expect(typeof sweepLine?.durationMs).toBe("number");
  });

  it("S10: paused while the report is prepared, then ended 30 minutes after the preparation ended", async () => {
    w = world();
    const sessionId = await w.h.start(); // last tap at 10:00
    w.setPrep(async () =>
      Date.now() < T0 + 12 * MIN
        ? ok({ preparing: true })
        : ok({ preparing: false, preparationEndedAt: iso(T0 + 12 * MIN) }),
    );
    w.h.jump(41 * MIN); // 10:41: 29 minutes after the preparation ended
    await w.run();
    expect(await stateOf(w.h.memory, sessionId)).toBe("ACTIVE");
    expect(w.lastReport().marking).toMatchObject({ marked: [], paused: 1 });
    w.h.jump(MIN); // 10:42
    await w.run();
    expect(w.lastReport().marking.marked).toEqual([sessionId]);
    // Marked and continued in the same run: every owner confirmed, so the session is gone by 10:43.
    expect(await stateOf(w.h.memory, sessionId)).toBe("ENDED");
    expect(w.h.events()).toContain("session.ending");
  });

  it("S11: a session kept alive by activity is never selected", async () => {
    w = world();
    const sessionId = await w.h.start();
    for (let minute = 1; minute <= 40; minute += 1) {
      w.h.jump(MIN);
      expect((await w.h.unit.service.touchActivity(sessionId)).ok).toBe(true);
      if (minute % 10 === 0) await w.run();
    }
    expect(await stateOf(w.h.memory, sessionId)).toBe("ACTIVE");
    expect(w.prepCalls.get(sessionId)).toBeUndefined();
  });

  it("S12: a phone asleep for 45 minutes: the sweep marks the session by 31 minutes and the tab then gets 401", async () => {
    w = world();
    const holdOwner = w.h.stubs.owners["findings-report"];
    holdOwner.behaviour = "fail"; // keep it ENDING so the state can be read
    const sessionId = await w.h.start();
    w.h.jump(30 * MIN);
    await w.run();
    expect(await stateOf(w.h.memory, sessionId)).toBe("ENDING");
    w.h.jump(15 * MIN);
    const resolved = await w.h.unit.service.resolveSession({ cookieValue: sessionId });
    expect(resolved).toMatchObject({ ok: false, error: { code: "SESSION_INVALID" } });
  });

  it("S13: an over-idle session ended by POST /session is continued by the next run", async () => {
    w = world();
    const old = await w.h.start();
    w.h.jump(35 * MIN);
    const started = await w.h.unit.service.startSession({ cookieValue: old });
    expect(started.ok && started.value.isNew).toBe(true);
    expect(await stateOf(w.h.memory, old)).toBe("ENDING");
    await w.run();
    expect(await stateOf(w.h.memory, old)).toBe("ENDED");
    expect(w.lastReport().slots.worked).toEqual([old]);
  });

  it("S14: preparationStatus failing for 3 minutes: not ended, preparation-unknown raised, ended once it answers", async () => {
    w = world();
    const sessionId = await w.h.start();
    w.setPrep(async () => fail("SERVICE_UNAVAILABLE", "synthetic outage"));
    w.h.jump(30 * MIN);
    for (let run = 0; run < 3; run += 1) {
      await w.run();
      expect(await stateOf(w.h.memory, sessionId)).toBe("ACTIVE");
      w.h.jump(MIN);
    }
    const unknown = w.h.logs
      .alerts()
      .filter((line) => line.event === "alert.session-privacy.preparation-unknown");
    expect(unknown).toHaveLength(3);
    expect(unknown.every((line) => line.count === 1)).toBe(true);
    w.setPrep(async () => ok({ preparing: false }));
    await w.run();
    expect(await stateOf(w.h.memory, sessionId)).toBe("ENDED");
  });

  it("BR5.6: the 2-hour ceiling on the last activity alone ends a paused session without asking", async () => {
    w = world();
    const sessionId = await w.h.start();
    w.setPrep(async () => ok({ preparing: true }));
    w.h.jump(119 * MIN);
    await w.run();
    expect(await stateOf(w.h.memory, sessionId)).toBe("ACTIVE");
    const asked = w.prepCalls.get(sessionId);
    w.h.jump(MIN); // 7,200 s since the last activity
    await w.run();
    expect(w.prepCalls.get(sessionId)).toBe(asked);
    expect(await stateOf(w.h.memory, sessionId)).toBe("ENDED");
  });

  it("R-10: 200 paused sessions cannot keep a newly due one out, and each paused one is re-checked within a few runs", async () => {
    w = world();
    const paused: SessionId[] = [];
    for (let i = 0; i < 200; i += 1) paused.push(await w.h.start());
    const pausedSet = new Set(paused);
    w.setPrep(async (id) => ok({ preparing: pausedSet.has(id) }));
    w.h.jump(31 * MIN);
    await w.run(); // every paused one is checked and skipped once
    expect(w.lastReport().marking.paused).toBe(200);
    const due = await w.h.start(); // its last activity is now
    w.h.jump(31 * MIN);
    await w.run();
    expect(w.lastReport().marking.marked).toEqual([due]);
    await w.run();
    await w.run();
    expect(paused.every((id) => (w.prepCalls.get(id) ?? 0) >= 2)).toBe(true);
    expect(await stateOf(w.h.memory, due)).toBe("ENDED");
  });

  it("BR5.7: ten slots, five reserved, 30 starts a run at the worst case, no start after 45 s and the run over by 55 s", async () => {
    const spy = claimSpy();
    w = world({ wrap: spy.wrap });
    expect(slotPlan(w.h.unit.settings)).toEqual({
      slots: 10,
      reserved: 5,
      startsPerSlot: 3,
      startsPerRun: 30,
    });
    w.h.stubs.owners["findings-report"].behaviour = "hang"; // every session uses 10 s of its 15 s
    const sessions: SessionId[] = [];
    for (let i = 0; i < 70; i += 1) sessions.push(await endingSession(w.h));
    const runStart = Date.now();
    await w.run();
    const claims = spy.calls.filter((c) => c.claimed);
    expect(claims.length).toBeGreaterThanOrEqual(30);
    expect(claims.length).toBeLessThan(70);
    expect(claims.every((c) => c.at - runStart < 45 * S)).toBe(true);
    expect(w.lastReport().durationMs).toBeLessThanOrEqual(55 * S);
    // The reserved slots ask for never-attempted sessions first.
    const first = spy.calls.filter((c) => c.at === runStart);
    expect(first.filter((c) => c.neverAttemptedOnly)).toHaveLength(5);
    // Every claim was released in the write that recorded the last attempt.
    for (const id of sessions) {
      const read = await w.h.memory.readSession(id);
      expect(read.ok && read.value?.session.claimUntil).toBeFalsy();
    }
  });

  it("R-15: a reserved slot takes a never-attempted session ahead of a backlog of attempted ones", async () => {
    const spy = claimSpy();
    w = world({ wrap: spy.wrap });
    w.h.stubs.cancel.behaviour = "fail";
    const backlog: SessionId[] = [];
    for (let i = 0; i < 12; i += 1) backlog.push(await endingSession(w.h));
    await w.run(); // each backlog session attempted once, cancel failed
    w.h.jump(2 * MIN);
    const fresh = await endingSession(w.h);
    const before = spy.calls.length;
    await w.run();
    const firstClaim = spy.calls.slice(before).find((c) => c.claimed);
    expect(firstClaim).toMatchObject({ neverAttemptedOnly: true, claimed: fresh });
  });

  it("R-01: a fast-failing cancel and a fast-failing owner are each visited once per run", async () => {
    w = world();
    const cancelFails = await endingSession(w.h);
    w.h.stubs.cancel.behaviour = (call) =>
      Promise.resolve(call === 1 ? fail("STORE_UNAVAILABLE", "synthetic") : ok(undefined));
    await w.run();
    expect(w.h.stubs.cancel.calls).toBe(1);
    expect(w.lastReport().slots.worked).toEqual([cancelFails]);
    // A second session whose owner fails at once.
    w.h.stubs.cancel.behaviour = "ok";
    w.h.stubs.owners["bill-analysis"].behaviour = "fail";
    w.h.jump(MIN);
    const ownerFails = await endingSession(w.h);
    await w.run();
    const worked = w.lastReport().slots.worked;
    expect(worked.filter((id) => id === ownerFails)).toHaveLength(1);
    expect(worked.filter((id) => id === cancelFails)).toHaveLength(1);
  });

  it("R-01: a claim still in flight when another slot's session is released never takes that session again", async () => {
    // As on a slow CI runner: every claim after the first waits 2 s before it reaches the store,
    // which is long enough for the first slot's fast-failing cancel to release its claim.
    let claims = 0;
    const slowClaims = (memory: InMemorySessionStore): SessionStore =>
      new Proxy(memory, {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver) as unknown;
          if (prop !== "claimNextForSweep" || typeof value !== "function") {
            return typeof value === "function" ? value.bind(target) : value;
          }
          return async (input: Parameters<SessionStore["claimNextForSweep"]>[0]) => {
            claims += 1;
            if (claims > 1) await new Promise((resolve) => setTimeout(resolve, 2 * S));
            return memory.claimNextForSweep(input);
          };
        },
      });
    w = world({ wrap: slowClaims });
    const cancelFails = await endingSession(w.h);
    w.h.stubs.cancel.behaviour = "fail";
    await w.run();
    expect(w.lastReport().slots.worked).toEqual([cancelFails]);
    expect(w.h.stubs.cancel.calls).toBe(1);
  });

  it("R-16: the 5 s due tolerance takes a 60 s wait on the next run; a later one waits", async () => {
    w = world();
    const soon = await endingSession(w.h);
    const later = await endingSession(w.h);
    const claim = async (id: SessionId, nextAttemptAt: number) => {
      const taken = await w.h.memory.claimForRequest(id, {
        now: Date.now(),
        until: Date.now() + 2 * MIN,
      });
      if (!taken.ok || taken.value.kind !== "claimed") throw new Error("claim");
      await w.h.memory.endingWrite(taken.value.claim, { nextAttemptAt }, { release: true });
    };
    await claim(soon, Date.now() + 4 * S);
    await claim(later, Date.now() + 6 * S);
    await w.run();
    expect(w.lastReport().slots.worked).toEqual([soon]);
    expect(await stateOf(w.h.memory, later)).toBe("ENDING");
  });

  it("S16: an owner down: six attempts across runs, one alert, the page at 1 hour, and the ending finishes once it is back", async () => {
    w = world();
    const owner = w.h.stubs.owners["findings-report"];
    owner.behaviour = "fail";
    const sessionId = await w.h.ready();
    const discard = await settle(w.h, w.h.unit.service.discardEverything(sessionId));
    expect(discard.ok && discard.value.deletionConfirmed).toBe(false);
    expect(w.h.alerts()).toContain("alert.session-privacy.deletion-pending");
    for (let run = 0; run < 4; run += 1) {
      w.h.jump(MIN);
      await w.run();
    }
    const read = await w.h.memory.readSession(sessionId);
    const attempts = read.ok ? (read.value?.ownerAttempts["findings-report"] ?? 0) : 0;
    expect(attempts).toBeGreaterThanOrEqual(6);
    expect(w.h.alerts().filter((a) => a === "alert.owner-delete-failed")).toHaveLength(1);
    expect(w.h.alerts()).not.toContain("alert.session-privacy.ending-stuck");
    w.h.jump(60 * MIN);
    await w.run();
    const stuck = w.h.logs
      .alerts()
      .filter((line) => line.event === "alert.session-privacy.ending-stuck");
    expect(stuck).toEqual([expect.objectContaining({ count: 1 })]);
    expect(w.h.alerts().filter((a) => a === "alert.owner-delete-failed")).toHaveLength(1);
    owner.behaviour = "ok";
    w.h.jump(MIN);
    await w.run();
    expect(await stateOf(w.h.memory, sessionId)).toBe("ENDED");
  });

  it("R-01: activity committed while preparationStatus is asked keeps the session open", async () => {
    w = world();
    const kept = await w.h.start();
    const ended = await w.h.start();
    w.h.jump(31 * MIN);
    w.setPrep(async (sessionId) => {
      // "Keep going" commits between the select and the mark, for one of the two sessions.
      if (sessionId === kept) expect((await w.h.unit.service.touchActivity(kept)).ok).toBe(true);
      return ok({ preparing: false });
    });
    expect(await w.run()).toEqual(ok({ processed: 1 }));
    expect(w.lastReport().marking).toMatchObject({ marked: [ended], activityMoved: 1 });
    expect(await stateOf(w.h.memory, kept)).toBe("ACTIVE");
    expect(await stateOf(w.h.memory, ended)).toBe("ENDED");
    const read = await w.h.memory.readSession(kept);
    expect(read.ok && read.value?.session.lastActivityAt).toBe(T0 + 31 * MIN);
    // A later run does not end it before its new 30 minutes are up.
    w.h.jump(29 * MIN);
    await w.run();
    expect(await stateOf(w.h.memory, kept)).toBe("ACTIVE");
  });

  it("the abort signal: no new claim or attempt, the attempt in flight recorded and its claim released", async () => {
    w = world();
    w.h.stubs.owners["case-processing"].behaviour = "hang";
    const first = await endingSession(w.h);
    const second = await endingSession(w.h);
    const third = await endingSession(w.h);
    const stop = new AbortController();
    const running = w.h.unit.service.idleSweep.run(stop.signal);
    await w.h.advance(3 * S); // every session's first owner attempt is in flight
    stop.abort();
    const answer = await settle(w.h, running);
    expect(answer).toEqual(ok({ processed: 3 }));
    for (const id of [first, second, third]) {
      const read = await w.h.memory.readSession(id);
      if (!read.ok || !read.value) throw new Error("read");
      expect(read.value.ownerAttempts["case-processing"]).toBe(1);
      expect(read.value.session.claimUntil).toBeUndefined();
    }
    expect(w.lastReport().durationMs).toBeLessThanOrEqual(11 * S);
  });

  it("the worker's stop signal stops a run the same way, and a later run starts nothing", async () => {
    const stop = new AbortController();
    w = world({ stopSignal: stop.signal });
    const sessionId = await endingSession(w.h);
    stop.abort();
    expect(await w.run()).toEqual(ok({ processed: 0 }));
    expect(await stateOf(w.h.memory, sessionId)).toBe("ENDING");
    expect(w.h.stubs.cancel.calls).toBe(0);
  });

  it("preparationStatus slowed to 3 s: every call stopped at 2 s and the run over by 55 s", async () => {
    w = world();
    for (let i = 0; i < 200; i += 1) await w.h.start();
    w.setPrep(
      () => new Promise((resolve) => setTimeout(() => resolve(ok({ preparing: false })), 3 * S)),
    );
    w.h.jump(31 * MIN);
    const runStart = Date.now();
    await w.run();
    const report = w.lastReport();
    expect(report.marking).toMatchObject({ marked: [], unknown: 200, leftOver: 0 });
    // 200 calls, 10 at a time, each stopped at 2 s: about 40 s, inside the 45 s window.
    expect(Date.now() - runStart).toBeLessThanOrEqual(55 * S);
    expect(report.durationMs).toBeGreaterThanOrEqual(38 * S);
    expect(
      w.h.logs.alerts().find((l) => l.event === "alert.session-privacy.preparation-unknown"),
    ).toMatchObject({ count: 200 });
  });

  it("calls each owner schema's remove_expired() once per run; a failing one is counted and the run goes on", async () => {
    const calls: string[] = [];
    const remover = (schema: string, answer: Result<number>): ExpiredRowRemover => ({
      schema,
      removeExpired: async () => {
        calls.push(schema);
        return answer;
      },
    });
    w = world({
      removers: [
        remover("session_feedback_insights", ok(7)),
        remover("session_findings_report", fail("STORE_UNAVAILABLE", "synthetic")),
      ],
    });
    expect(await w.run()).toEqual(ok({ processed: 0 }));
    await w.run();
    expect(calls).toEqual([
      "session_feedback_insights",
      "session_findings_report",
      "session_feedback_insights",
      "session_findings_report",
    ]);
    expect(w.lastReport().housekeeping).toMatchObject({ expiredRemoved: 7, expiredFailed: 1 });
  });

  it("refuses a remover list with a bad or repeated schema name when the unit is built", () => {
    const remover = (schema: string): ExpiredRowRemover => ({
      schema,
      removeExpired: async () => ok(0),
    });
    expect(() => world({ removers: [remover("public; DROP")] })).toThrow(/owner schema/);
    w?.h.stop();
    expect(() =>
      world({
        removers: [remover("session_feedback_insights"), remover("session_feedback_insights")],
      }),
    ).toThrow(/twice/);
  });

  it("a store failure answers its code after the rest of the run, and no log line carries a session ID", async () => {
    let failSelect = true;
    w = world({
      fault: (op) => (op === "selectIdleDue" && failSelect ? "STORE_UNAVAILABLE" : undefined),
    });
    const ending = await endingSession(w.h);
    const idle = await w.h.start();
    w.h.jump(31 * MIN);
    const answer = await w.run();
    expect(answer).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
    expect(await stateOf(w.h.memory, ending)).toBe("ENDED"); // the slots still ran
    failSelect = false;
    expect(await w.run()).toEqual(ok({ processed: 1 }));
    expect(await stateOf(w.h.memory, idle)).toBe("ENDED");
    const raw = w.h.logs.raw();
    for (const id of [ending, idle]) expect(raw).not.toContain(id);
  });
});
