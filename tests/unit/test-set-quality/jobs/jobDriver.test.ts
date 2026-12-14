// Step 35: the non-awaiting job driver (NFR2.2; reliability-design section 11): a 10-minute hourly
// job neither delays the one-minute jobs nor causes a missed-run alert.
import { ok } from "@/contracts/server/errors/result";
import { startJobDriver, type DriverTimers } from "@/contracts/server/jobs/jobDriver";
import { JobRunner } from "@/contracts/server/jobs/scheduledJobs";
import { captureLogs } from "../../contracts/harness/logCapture";

/** Timers the test drives by hand. */
function manualTimers() {
  let callback: (() => void) | undefined;
  let interval = 0;
  let cleared = false;
  const timers: DriverTimers = {
    setInterval: (cb, ms) => {
      callback = cb;
      interval = ms;
      return 1;
    },
    clearInterval: () => {
      cleared = true;
    },
  };
  return {
    timers,
    fire: () => callback?.(),
    interval: () => interval,
    cleared: () => cleared,
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("startJobDriver (CN-49)", () => {
  it("starts the one-minute jobs every minute while a 10-minute hourly run is still going", async () => {
    const logs = captureLogs();
    try {
      let now = Date.parse("2026-12-13T10:00:00.000Z");
      const runner = new JobRunner();
      let finishHourly: () => void = () => undefined;
      let hourlyRuns = 0;
      let minuteRuns = 0;
      runner.register({
        name: "test-set-quarantine-sweep",
        schedule: "every hour",
        intervalSeconds: 3600,
        run: () =>
          new Promise((resolve) => {
            hourlyRuns += 1;
            finishHourly = () => resolve(ok({ processed: 0 }));
          }),
      });
      runner.register({
        name: "test-set-render",
        schedule: "every minute",
        intervalSeconds: 60,
        run: async () => {
          minuteRuns += 1;
          return ok({ processed: 0 });
        },
      });
      const manual = manualTimers();
      const driver = startJobDriver(runner, {
        intervalMs: 60_000,
        clock: { now: () => now },
        timers: manual.timers,
      });
      expect(manual.interval()).toBe(60_000);
      manual.fire();
      await settle();
      expect(hourlyRuns).toBe(1);
      expect(minuteRuns).toBe(1);
      for (let minute = 1; minute <= 10; minute += 1) {
        now += 60_000;
        manual.fire();
        await settle();
      }
      // Ten more one-minute runs while the hourly run is still going: nothing waited on it.
      expect(minuteRuns).toBe(11);
      expect(hourlyRuns).toBe(1);
      expect(driver.inFlight).toBe(1);
      finishHourly();
      await settle();
      expect(driver.inFlight).toBe(0);
      expect(logs.alerts().map((a) => a.event)).toEqual([]);
      driver.stop();
      expect(manual.cleared()).toBe(true);
    } finally {
      logs.stop();
    }
  });

  it("logs a fault of runDue and keeps ticking", async () => {
    const logs = captureLogs();
    try {
      const manual = manualTimers();
      let calls = 0;
      const driver = startJobDriver(
        {
          runDue: async () => {
            calls += 1;
            throw new Error("boom");
          },
        },
        { timers: manual.timers },
      );
      manual.fire();
      driver.tick();
      await settle();
      expect(calls).toBe(2);
      expect(driver.inFlight).toBe(0);
      expect(logs.lines().some((l) => l.event === "unit.fault")).toBe(true);
      driver.stop();
    } finally {
      logs.stop();
    }
  });

  it("uses real timers by default", async () => {
    jest.useFakeTimers();
    try {
      let calls = 0;
      const driver = startJobDriver({ runDue: async () => void (calls += 1) });
      await jest.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(1);
      driver.stop();
      await jest.advanceTimersByTimeAsync(60_000);
      expect(calls).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
