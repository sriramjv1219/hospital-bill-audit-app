// The dev and E2E job driver (document-intake code-generation Q11 A, Step 57; founder fix after
// the Group 4 review): it starts in local development and in the Playwright production build (the
// `skeleton` profile), never in the launch profile, during `next build`, in the edge runtime or
// under Jest, and only once per process. No real timer is left running.
import type { DriverTimers } from "@/contracts/server/jobs/jobDriver";
import {
  processSingleton,
  resetProcessSingleton,
} from "@/contracts/server/config/processSingleton";
import {
  devJobDriverDecision,
  startDevJobDriver,
  stopDevJobDriver,
} from "@/contracts/standins/devJobDriver";
import { register } from "@/instrumentation";

/** `next dev`: Node.js runtime, development, no profile stated (so `skeleton`). */
const DEV = { NEXT_RUNTIME: "nodejs", NODE_ENV: "development" } as const;
/** The Playwright server: `next start` on the production build in the `skeleton` profile. */
const E2E = { NEXT_RUNTIME: "nodejs", NODE_ENV: "production", APP_BUILD_PROFILE: "skeleton" };
const LAUNCH = { NEXT_RUNTIME: "nodejs", NODE_ENV: "production", APP_BUILD_PROFILE: "launch" };

/** Timers that record the intervals set and cleared, and never fire on their own. */
class RecordingTimers implements DriverTimers {
  readonly set: Array<{ callback: () => void; ms: number }> = [];
  cleared = 0;
  setInterval(callback: () => void, ms: number): unknown {
    this.set.push({ callback, ms });
    return this.set.length;
  }
  clearInterval(): void {
    this.cleared += 1;
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => stopDevJobDriver());

describe("where the driver may run", () => {
  it("starts in local development and in the E2E production build", () => {
    expect(devJobDriverDecision(DEV)).toEqual({ start: true });
    expect(devJobDriverDecision(E2E)).toEqual({ start: true });
  });

  it("never starts in the launch profile, or in production without a stated profile", () => {
    expect(devJobDriverDecision(LAUNCH)).toEqual({ start: false, reason: "profile" });
    expect(devJobDriverDecision({ NEXT_RUNTIME: "nodejs", NODE_ENV: "production" })).toEqual({
      start: false,
      reason: "profile",
    });
    expect(devJobDriverDecision({ ...E2E, APP_BUILD_PROFILE: "reader-test" })).toEqual({
      start: false,
      reason: "profile",
    });
    expect(devJobDriverDecision({ ...E2E, APP_BUILD_PROFILE: "not-a-profile" })).toEqual({
      start: false,
      reason: "profile",
    });
  });

  it("never starts during next build, outside Node.js or under Jest", () => {
    expect(devJobDriverDecision({ ...E2E, NEXT_PHASE: "phase-production-build" })).toEqual({
      start: false,
      reason: "next-build",
    });
    expect(devJobDriverDecision({ ...E2E, NEXT_RUNTIME: "edge" })).toEqual({
      start: false,
      reason: "not-nodejs",
    });
    expect(devJobDriverDecision({ NODE_ENV: "development" })).toEqual({
      start: false,
      reason: "not-nodejs",
    });
    expect(devJobDriverDecision({ ...DEV, JEST_WORKER_ID: "1" })).toEqual({
      start: false,
      reason: "jest",
    });
    expect(devJobDriverDecision({ NEXT_RUNTIME: "nodejs", NODE_ENV: "test" })).toEqual({
      start: false,
      reason: "jest",
    });
  });

  it("this Jest process itself is refused, so instrumentation never starts one here", async () => {
    expect(devJobDriverDecision(process.env).start).toBe(false);
    expect(startDevJobDriver()).toBeUndefined();
    const saved = process.env.NEXT_RUNTIME;
    process.env.NEXT_RUNTIME = "nodejs";
    try {
      await register();
      expect(processSingleton("dev-job-driver", () => "none")).toBe("none");
    } finally {
      resetProcessSingleton("dev-job-driver");
      if (saved === undefined) delete process.env.NEXT_RUNTIME;
      else process.env.NEXT_RUNTIME = saved;
    }
  });

  it("instrumentation does nothing in the edge runtime", async () => {
    const saved = process.env.NEXT_RUNTIME;
    process.env.NEXT_RUNTIME = "edge";
    try {
      await expect(register()).resolves.toBeUndefined();
    } finally {
      if (saved === undefined) delete process.env.NEXT_RUNTIME;
      else process.env.NEXT_RUNTIME = saved;
    }
  });
});

describe("one driver per process", () => {
  it("starts once in development and answers the same driver on a second start", () => {
    const timers = new RecordingTimers();
    const runner = { runDue: jest.fn(async () => ({})) };
    const first = startDevJobDriver(DEV, { runner, timers });
    const second = startDevJobDriver(DEV, { runner, timers });
    expect(first).toBeDefined();
    expect(second).toBe(first);
    expect(timers.set).toHaveLength(1);
    expect(timers.set[0].ms).toBe(60_000);
  });

  it("does not start in production, so nothing is set", () => {
    const timers = new RecordingTimers();
    expect(startDevJobDriver(LAUNCH, { timers })).toBeUndefined();
    expect(timers.set).toHaveLength(0);
  });

  it("calls the runner on each tick, and stops cleanly so a later start is a new driver", async () => {
    const timers = new RecordingTimers();
    const runner = { runDue: jest.fn(async () => ({})) };
    const first = startDevJobDriver(E2E, { runner, timers, intervalMs: 1_000 });
    expect(timers.set[0].ms).toBe(1_000);
    timers.set[0].callback();
    await settle();
    expect(runner.runDue).toHaveBeenCalledTimes(1);
    stopDevJobDriver();
    expect(timers.cleared).toBe(1);
    stopDevJobDriver();
    expect(timers.cleared).toBe(1);
    const again = startDevJobDriver(E2E, { runner, timers });
    expect(again).not.toBe(first);
    expect(timers.set).toHaveLength(2);
  });

  it("runs the container's JobRunner by default, building the container only on a tick", async () => {
    const runDue = jest.fn(async () => ({}));
    resetProcessSingleton("stand-in-container");
    processSingleton("stand-in-container", () => ({ caseProcessing: { runner: { runDue } } }));
    try {
      const timers = new RecordingTimers();
      const driver = startDevJobDriver(DEV, { timers });
      expect(runDue).not.toHaveBeenCalled();
      driver!.tick();
      while (driver!.inFlight > 0) await settle();
      expect(runDue).toHaveBeenCalledTimes(1);
    } finally {
      resetProcessSingleton("stand-in-container");
    }
  });

  it("uses unref'd real timers by default, which stop without leaving a handle", () => {
    const driver = startDevJobDriver(DEV, { runner: { runDue: async () => ({}) } });
    expect(driver).toBeDefined();
    stopDevJobDriver();
  });
});
