// case-processing code-generation Step 6: the scheduled-job run lock of Step 4 (TS-4;
// reliability-design section 6; NFR3.11), in memory with a fake clock and fake timers. The runner's
// behaviour without a lock is covered unchanged by tests/unit/contracts/infra/scheduledJobs.test.ts.
import type { Result } from "@/contracts/types/errors";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { ok } from "@/contracts/server/errors/result";
import { InMemoryRunLock } from "@/contracts/server/jobs/runLock";
import { JobRunner, type RunnerTimers } from "@/contracts/server/jobs/scheduledJobs";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";

const MINUTE = 60_000;

function fakeClock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function fakeTimers() {
  const callbacks = new Map<number, () => void>();
  let next = 0;
  const timers: RunnerTimers = {
    setInterval: (callback) => {
      next += 1;
      callbacks.set(next, callback);
      return next;
    },
    clearInterval: (handle) => void callbacks.delete(handle as number),
  };
  return { timers, fireAll: () => [...callbacks.values()].forEach((cb) => cb()), callbacks };
}

function job(over: Partial<ScheduledJob> = {}): ScheduledJob {
  return {
    name: "session-idle-sweep",
    schedule: "every minute",
    intervalSeconds: 60,
    run: async () => ok({ processed: 1 }),
    ...over,
  };
}

/** A job whose run waits until released, recording the signal it was given. */
function heldJob(name = "consented-record-deletion") {
  let release: (value: Result<{ processed: number }>) => void = () => undefined;
  const signals: (AbortSignal | undefined)[] = [];
  let runs = 0;
  const scheduled = job({
    name,
    intervalSeconds: 3600,
    run: (signal) => {
      runs += 1;
      signals.push(signal);
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  });
  return {
    job: scheduled,
    signals,
    runs: () => runs,
    finish: () => release(ok({ processed: 0 })),
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe("InMemoryRunLock", () => {
  it("gives one token per interval and none while the lock is held", async () => {
    const clock = fakeClock();
    const lock = new InMemoryRunLock({ clock });
    const first = await lock.take("a", MINUTE, "w1");
    expect(first).toBe(1);
    expect(await lock.take("a", MINUTE, "w2")).toBeNull();
    await lock.finish("a", first!);
    clock.advance(30_000);
    expect(await lock.take("a", MINUTE, "w2")).toBeNull();
    clock.advance(25_000); // 55 s: due within the 5 s tolerance (review R-07)
    expect(await lock.take("a", MINUTE, "w2")).toBe(2);
  });

  it("takes a lost run at once once its lease ran out, whatever the interval (review R-06)", async () => {
    const clock = fakeClock();
    const lock = new InMemoryRunLock({ clock });
    const token = await lock.take("hourly", 3_600_000, "w1");
    clock.advance(44_000);
    expect(await lock.take("hourly", 3_600_000, "w2")).toBeNull();
    clock.advance(2_000);
    expect(await lock.take("hourly", 3_600_000, "w2")).toBe(token! + 1);
    expect(await lock.renew("hourly", token!)).toBe(false);
    await lock.finish("hourly", token!); // a stale finish changes nothing
    expect(lock.holderOf("hourly")).toBe("w2");
  });

  it("answers the last start and renews only with the current token", async () => {
    const clock = fakeClock(5_000);
    const lock = new InMemoryRunLock({ clock });
    expect(await lock.lastStartedAt("a")).toBeNull();
    const token = await lock.take("a", MINUTE, "w1");
    expect((await lock.lastStartedAt("a"))?.getTime()).toBe(5_000);
    clock.advance(40_000);
    expect(await lock.renew("a", token!)).toBe(true);
    clock.advance(40_000); // still held: the renewal moved the lease on
    expect(await lock.take("a", MINUTE, "w2")).toBeNull();
  });

  it("uses scaled durations when given them (the test time scale)", async () => {
    const clock = fakeClock();
    const lock = new InMemoryRunLock({ clock, leaseMs: 4_500, dueToleranceMs: 500 });
    const token = await lock.take("a", 6_000, "w1");
    clock.advance(4_600);
    expect(await lock.take("a", 6_000, "w2")).toBe(token! + 1);
  });
});

describe("JobRunner with a run lock (TS-4)", () => {
  let logs: CapturedLogs;
  beforeEach(() => {
    logs = captureLogs();
  });
  afterEach(() => logs.stop());

  it("refuses a lock without a holder", () => {
    expect(() => new JobRunner({ lock: new InMemoryRunLock() })).toThrow("holder");
  });

  it("runs a job once per interval across two workers, never on both", async () => {
    const clock = fakeClock();
    const lock = new InMemoryRunLock({ clock });
    let runs = 0;
    const counting = job({ run: async () => ok({ processed: (runs += 1) }) });
    const a = new JobRunner({ lock, holder: "w1", timers: fakeTimers().timers });
    const b = new JobRunner({ lock, holder: "w2", timers: fakeTimers().timers });
    a.register(counting);
    b.register(counting);
    expect((await a.runDue(clock.now()))["session-idle-sweep"]).toEqual({
      status: "ran",
      processed: 1,
    });
    expect((await b.runDue(clock.now()))["session-idle-sweep"]).toEqual({ status: "skipped" });
    clock.advance(MINUTE);
    await b.runDue(clock.now());
    await a.runDue(clock.now());
    expect(runs).toBe(2);
  });

  it("renews while running and finishes the lock when the run ends", async () => {
    const clock = fakeClock();
    const lock = new InMemoryRunLock({ clock });
    const timers = fakeTimers();
    const held = heldJob();
    const runner = new JobRunner({ lock, holder: "w1", timers: timers.timers });
    runner.register(held.job);
    const outcome = runner.runDue(clock.now());
    await flush();
    expect(timers.callbacks.size).toBe(1);
    clock.advance(40_000);
    timers.fireAll();
    await flush();
    clock.advance(40_000); // 80 s in: only the renewal keeps it
    expect(lock.holderOf(held.job.name)).toBe("w1");
    held.finish();
    expect((await outcome)[held.job.name]).toEqual({ status: "ran", processed: 0 });
    expect(timers.callbacks.size).toBe(0);
    expect(lock.holderOf(held.job.name)).toBeUndefined();
  });

  it("fires the job's stop signal and logs the lost lock when a renewal fails", async () => {
    const clock = fakeClock();
    const lock = new InMemoryRunLock({ clock });
    const timers = fakeTimers();
    const held = heldJob();
    const runner = new JobRunner({ lock, holder: "w1", timers: timers.timers });
    runner.register(held.job);
    const outcome = runner.runDue(clock.now());
    await flush();
    clock.advance(46_000); // the store was out of reach: the lease ran out
    const other = new JobRunner({ lock, holder: "w2", timers: fakeTimers().timers });
    other.register(job({ name: held.job.name, intervalSeconds: 3600 }));
    expect((await other.runDue(clock.now()))[held.job.name]).toEqual({
      status: "ran",
      processed: 1,
    });
    timers.fireAll();
    await flush();
    expect(held.signals[0]?.aborted).toBe(true);
    expect(logs.lines().some((l) => l.event === "scheduled-job.lock-lost")).toBe(true);
    held.finish();
    await outcome;
  });

  it("raises the missed-run alert from the lock's last start, across a restart (R-18)", async () => {
    const clock = fakeClock();
    const lock = new InMemoryRunLock({ clock });
    const before = new JobRunner({ lock, holder: "w1", timers: fakeTimers().timers });
    before.register(job());
    await before.runDue(clock.now());
    clock.advance(2 * MINUTE);
    const restarted = new JobRunner({ lock, holder: "w1-new", timers: fakeTimers().timers });
    restarted.register(job());
    await restarted.runDue(clock.now());
    expect(logs.alerts().map((a) => a.event)).toContain("alert.scheduled-job-missed");
  });

  it("does not run a job again in its own process while its run is going", async () => {
    const clock = fakeClock();
    const lock = new InMemoryRunLock({ clock });
    const held = heldJob();
    const runner = new JobRunner({ lock, holder: "w1", timers: fakeTimers().timers });
    runner.register(held.job);
    const first = runner.runDue(clock.now());
    await flush();
    clock.advance(2 * 3_600_000);
    expect(await runner.runDue(clock.now())).toEqual({});
    expect(held.runs()).toBe(1);
    held.finish();
    await first;
  });

  it("runs a job asked for by hand while the lock is free, and skips it while held", async () => {
    const clock = fakeClock();
    const lock = new InMemoryRunLock({ clock });
    const runner = new JobRunner({ lock, holder: "w1", timers: fakeTimers().timers });
    runner.register(job());
    expect(await runner.runOnce("session-idle-sweep", clock.now())).toEqual({
      status: "ran",
      processed: 1,
    });
    expect(await runner.runOnce("session-idle-sweep", clock.now())).toEqual({
      status: "ran",
      processed: 1,
    });
    await lock.take("session-idle-sweep", 0, "w2");
    expect(await runner.runOnce("session-idle-sweep", clock.now())).toEqual({
      status: "skipped",
    });
  });

  it("uses the scaled interval at the test time scale (6 s for a 60 s job)", async () => {
    const clock = fakeClock();
    const lock = new InMemoryRunLock({ clock, leaseMs: 4_500, dueToleranceMs: 500 });
    const runner = new JobRunner({
      lock,
      holder: "w1",
      timeScale: 0.1,
      timers: fakeTimers().timers,
    });
    let runs = 0;
    runner.register(job({ run: async () => ok({ processed: (runs += 1) }) }));
    await runner.runDue(clock.now());
    clock.advance(5_600);
    await runner.runDue(clock.now());
    expect(runs).toBe(2);
  });
});
