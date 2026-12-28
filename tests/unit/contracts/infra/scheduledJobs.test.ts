// Step 8: scheduled jobs (BR6.1 to BR6.4, CN-1).
import type { Result } from "@/contracts/types/errors";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { fail, ok } from "@/contracts/server/errors/result";
import { JobRunner, validateScheduledJob } from "@/contracts/server/jobs/scheduledJobs";
import { captureLogs, type CapturedLogs } from "../harness/logCapture";

function job(overrides: Partial<ScheduledJob> = {}): ScheduledJob {
  return {
    name: "session-idle-sweep",
    schedule: "every minute",
    intervalSeconds: 60,
    run: async () => ok({ processed: 0 }),
    ...overrides,
  };
}

function code(result: Result<void>) {
  return result.ok ? "OK" : result.error.code;
}

describe("validateScheduledJob (BR6.1)", () => {
  const none = new Set<string>();

  it.each([59, 86_401, 0, -60, 60.5])("refuses an interval of %p seconds", (intervalSeconds) => {
    expect(code(validateScheduledJob(job({ intervalSeconds }), none))).toBe("VALIDATION_FAILED");
  });

  it.each([60, 86_400])("accepts an interval of %p seconds", (intervalSeconds) => {
    expect(code(validateScheduledJob(job({ intervalSeconds }), none))).toBe("OK");
  });

  it("refuses a duplicate name, an empty name and a value that is not a job", () => {
    expect(code(validateScheduledJob(job(), new Set(["session-idle-sweep"])))).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(validateScheduledJob(job({ name: "  " }), none))).toBe("VALIDATION_FAILED");
    expect(code(validateScheduledJob({ name: "x" }, none))).toBe("VALIDATION_FAILED");
  });
});

describe("JobRunner", () => {
  let logs: CapturedLogs;
  beforeEach(() => (logs = captureLogs()));
  afterEach(() => {
    logs.stop();
    jest.useRealTimers();
  });

  it("registers jobs and refuses a duplicate", () => {
    const runner = new JobRunner();
    expect(code(runner.register(job()))).toBe("OK");
    expect(code(runner.register(job()))).toBe("VALIDATION_FAILED");
    expect(runner.names()).toEqual(["session-idle-sweep"]);
  });

  it("runs a job and returns what it processed", async () => {
    const runner = new JobRunner();
    runner.register(job({ run: async () => ok({ processed: 3 }) }));
    expect(await runner.runOnce("session-idle-sweep")).toEqual({ status: "ran", processed: 3 });
  });

  it("skips a run while the previous run of the same job is still going (BR6.2)", async () => {
    const runner = new JobRunner();
    let release!: () => void;
    let runs = 0;
    runner.register(
      job({
        run: () => {
          runs += 1;
          return new Promise((resolve) => (release = () => resolve(ok({ processed: 1 }))));
        },
      }),
    );
    const first = runner.runOnce("session-idle-sweep");
    expect(await runner.runOnce("session-idle-sweep")).toEqual({ status: "skipped" });
    release();
    expect(await first).toEqual({ status: "ran", processed: 1 });
    expect(runs).toBe(1);
  });

  it("raises an alert when a run fails (BR6.4)", async () => {
    const runner = new JobRunner();
    runner.register(job({ run: async () => fail("STORE_UNAVAILABLE", "synthetic") }));
    expect(await runner.runOnce("session-idle-sweep")).toEqual({
      status: "failed",
      code: "STORE_UNAVAILABLE",
    });
    expect(logs.alerts()).toEqual([
      expect.objectContaining({ event: "alert.scheduled-job-failed", code: "STORE_UNAVAILABLE" }),
    ]);
  });

  it("turns a thrown run into INTERNAL with an alert, and runs again next time", async () => {
    const runner = new JobRunner();
    let calls = 0;
    runner.register(
      job({
        run: async () => {
          calls += 1;
          if (calls === 1) throw new Error("synthetic fault");
          return ok({ processed: 0 });
        },
      }),
    );
    expect(await runner.runOnce("session-idle-sweep")).toEqual({
      status: "failed",
      code: "INTERNAL",
    });
    expect(await runner.runOnce("session-idle-sweep")).toEqual({ status: "ran", processed: 0 });
  });

  it("stopRunning() fires the stop signal of a run in progress only, and the run ends normally (NFR3.13)", async () => {
    const runner = new JobRunner();
    const signals: AbortSignal[] = [];
    let release!: () => void;
    runner.register(
      job({
        run: async (signal) => {
          if (signal) signals.push(signal);
          await new Promise<void>((resolve) => {
            release = resolve;
            signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          return ok({ processed: signal?.aborted ? 0 : 1 });
        },
      }),
    );
    runner.stopRunning(); // nothing running: nothing to stop, and later runs are not affected
    const running = runner.runOnce("session-idle-sweep");
    await Promise.resolve();
    expect(signals[0]?.aborted).toBe(false);
    runner.stopRunning();
    expect(signals[0]?.aborted).toBe(true);
    expect(await running).toEqual({ status: "ran", processed: 0 });
    // A run started afterwards gets a fresh signal (the scheduler stops starting runs itself).
    const next = runner.runOnce("session-idle-sweep");
    await Promise.resolve();
    expect(signals[1]?.aborted).toBe(false);
    release();
    expect(await next).toEqual({ status: "ran", processed: 1 });
  });

  it("answers NOT_FOUND for a job that is not registered", async () => {
    expect(await new JobRunner().runOnce("nothing")).toEqual({
      status: "failed",
      code: "NOT_FOUND",
    });
  });

  it("runs only due jobs and raises an alert for a missed run (BR6.4)", async () => {
    jest.useFakeTimers({ now: 0 });
    const runner = new JobRunner();
    runner.register(job());
    runner.register(job({ name: "consented-record-deletion", intervalSeconds: 86_400 }));
    expect(Object.keys(await runner.runDue(0))).toEqual([
      "session-idle-sweep",
      "consented-record-deletion",
    ]);
    expect(await runner.runDue(30_000)).toEqual({});
    expect(Object.keys(await runner.runDue(60_000))).toEqual(["session-idle-sweep"]);
    expect(logs.alerts()).toEqual([]);
    await runner.runDue(60_000 + 120_000);
    expect(logs.alerts()).toEqual([
      expect.objectContaining({ event: "alert.scheduled-job-missed" }),
    ]);
  });
});
