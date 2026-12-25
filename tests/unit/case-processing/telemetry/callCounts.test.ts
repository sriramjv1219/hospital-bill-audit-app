// case-processing code-generation Steps 45 and 46: the call counts behind the good-call ratio
// (NFR3.1, NFR18.1; monitoring-design "Good-call ratio"; R-16 via Q4 A), each job end event once per
// job, each milestone once per session, the queue gauge every minute while a worker runs, and the log
// capture (NFR18.4): no line carries a session ID, a file ID, a page ID or page text. Synthetic
// sessions and pages only; Jest's fake timers drive the real clock.
import { EventEmitter } from "node:events";
import * as progressRoute from "@/app/api/progress/route";
import { defaultProcessingSettings } from "@/contracts/server/config/processingConfig";
import { fail, ok } from "@/contracts/server/errors/result";
import { afterResponse } from "@/contracts/server/routes/afterResponse";
import { getContainer } from "@/contracts/standins/container";
import { systemClock } from "@/units/case-processing/boundary";
import { createCaseProcessing } from "@/units/case-processing";
import { InMemoryProcessingStore } from "@/units/case-processing/store/inMemoryStore";
import { BAD_CALL_CODES, CallCounts } from "@/units/case-processing/telemetry/callCounts";
import { Gauges } from "@/units/case-processing/worker/gauges";
import { apiEnv, call, type ApiEnv } from "../../contracts/api/helpers";
import { openSession } from "../../contracts/api/journey";
import { executorHarness } from "../executor/harness";
import { newSession } from "../support";
import { captureLogs } from "../worker/workerHarness";

const settings = defaultProcessingSettings("test");
const MINUTE = settings.durations.gauges;

let logs: ReturnType<typeof captureLogs>;
beforeEach(() => {
  jest.useFakeTimers();
  logs = captureLogs();
});
afterEach(() => {
  logs.stop();
  jest.useRealTimers();
});
const counts = (name: string) =>
  logs.events(name).map((l) => (JSON.parse(l) as { count: number }).count);
const parsedAll = () => logs.lines.map((l) => JSON.parse(l) as Record<string, unknown>);

describe("the call counts (NFR3.1; Step 45)", () => {
  it("counts calls and the INTERNAL and STORE_UNAVAILABLE answers, then resets on a flush", () => {
    const c = new CallCounts({ intervalMs: MINUTE });
    c.record(ok(1));
    c.record(fail("NOT_FOUND", "synthetic"));
    c.record(fail("INTERNAL", "synthetic"));
    c.record(fail("STORE_UNAVAILABLE", "synthetic"));
    c.record(fail("RATE_LIMITED", "synthetic"));
    expect(c.pending).toEqual({ calls: 5, bad: 2 });
    c.flush();
    expect(counts("case-processing.calls")).toEqual([5]);
    expect(counts("case-processing.bad-calls")).toEqual([2]);
    expect(c.pending).toEqual({ calls: 0, bad: 0 });
    expect(BAD_CALL_CODES).toEqual(["INTERNAL", "STORE_UNAVAILABLE"]);
  });

  it("sends nothing for an interval with no call, and the gauges carry only count", () => {
    const c = new CallCounts({ intervalMs: MINUTE });
    c.flush();
    expect(logs.lines).toHaveLength(0);
    c.record(ok(1));
    c.flush();
    for (const line of parsedAll()) {
      expect(Object.keys(line).sort()).toEqual(["count", "event", "level", "time"]);
    }
  });

  it("flushes every 60 s on its timer, and not after stop", async () => {
    const c = new CallCounts({ intervalMs: MINUTE });
    c.start();
    c.start();
    c.record(ok(1));
    await jest.advanceTimersByTimeAsync(MINUTE);
    c.record(ok(1));
    c.record(ok(1));
    await jest.advanceTimersByTimeAsync(MINUTE);
    expect(counts("case-processing.calls")).toEqual([1, 2]);
    c.stop();
    c.record(ok(1));
    await jest.advanceTimersByTimeAsync(3 * MINUTE);
    expect(counts("case-processing.calls")).toEqual([1, 2]);
  });

  it("flushes at the end of a request only once 60 s have passed since the last flush", () => {
    const c = new CallCounts({ intervalMs: MINUTE, clock: systemClock });
    const scheduled: (() => void)[] = [];
    const schedule = (task: () => void) => void scheduled.push(task);
    c.record(ok(1));
    afterResponse(() => void c.flushIfDue(), schedule);
    expect(logs.lines).toHaveLength(0);
    scheduled.shift()!();
    expect(logs.lines).toHaveLength(0);
    jest.setSystemTime(Date.now() + MINUTE);
    afterResponse(() => void c.flushIfDue(), schedule);
    expect(logs.lines).toHaveLength(0);
    scheduled.shift()!();
    expect(counts("case-processing.calls")).toEqual([1]);
    expect(c.flushIfDue()).toBe(false);
  });

  it("runs the task at once outside a request scope, and throws any other error", () => {
    let ran = 0;
    afterResponse(() => void (ran += 1));
    expect(ran).toBe(1);
    const broken = () => {
      throw new Error("synthetic scheduler fault");
    };
    expect(() => afterResponse(() => void (ran += 1), broken)).toThrow("synthetic scheduler fault");
    expect(ran).toBe(1);
  });

  it("flushes once on SIGTERM, and the listener can be removed", () => {
    const signals = new EventEmitter();
    const c = new CallCounts({ intervalMs: MINUTE });
    c.flushOnSigterm(signals);
    c.record(ok(1));
    signals.emit("SIGTERM");
    expect(counts("case-processing.calls")).toEqual([1]);
    c.record(ok(1));
    signals.emit("SIGTERM");
    expect(counts("case-processing.calls")).toEqual([1]);
    const remove = c.flushOnSigterm(signals);
    remove();
    signals.emit("SIGTERM");
    expect(counts("case-processing.calls")).toEqual([1]);
    expect(signals.listenerCount("SIGTERM")).toBe(0);
  });

  it("counts a thrown operation as a bad call and throws it on", async () => {
    const c = new CallCounts({ intervalMs: MINUTE });
    const thrower = c.counted(async (): Promise<ReturnType<typeof ok>> => {
      throw new Error("synthetic");
    });
    await expect(thrower()).rejects.toThrow("synthetic");
    expect(c.pending).toEqual({ calls: 1, bad: 1 });
    expect(() => new CallCounts({ intervalMs: 0 })).toThrow("positive");
  });

  it("counts every operation of the unit, from routes and from other units", async () => {
    let failing = false;
    const store = new InMemoryProcessingStore({
      clock: systemClock,
      hooks: { fault: (op) => failing && op === "readSession" },
    });
    const callCounts = new CallCounts({ intervalMs: MINUTE });
    const unit = createCaseProcessing({ store, settings, callCounts });
    const sessionId = newSession();
    expect((await unit.progress(sessionId)).ok).toBe(false);
    expect((await unit.isPreparing(sessionId)).ok).toBe(true);
    expect((await unit.cancel(sessionId)).ok).toBe(true);
    failing = true;
    const unavailable = await unit.progress(sessionId);
    expect(!unavailable.ok && unavailable.error.code).toBe("STORE_UNAVAILABLE");
    failing = false;
    expect((await unit.retryJob(sessionId)).ok).toBe(false);
    expect((await unit.startJob({ sessionId, from: "bill-model" })).ok).toBe(true);
    expect((await unit.deleteSessionData(sessionId)).ok).toBe(true);
    expect(callCounts.pending).toEqual({ calls: 7, bad: 1 });
    await unit.shutdown();
    expect(counts("case-processing.calls")).toEqual([7]);
    expect(counts("case-processing.bad-calls")).toEqual([1]);
  });
});

describe("the end-of-request flush on the processing routes (Step 45)", () => {
  let env: ApiEnv;
  beforeEach(async () => {
    jest.useRealTimers();
    env = await apiEnv();
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await env.cleanup();
  });

  it("asks for a due flush on GET /progress", async () => {
    const cookie = await openSession();
    const due = jest.spyOn(getContainer().caseProcessing.callCounts, "flushIfDue");
    const response = await call(progressRoute.GET, "GET", "/progress", { cookie });
    expect(response.status).toBe(404);
    expect(due).toHaveBeenCalledTimes(1);
  });
});

describe("job events, milestones and gauges (NFR18.1; Step 46)", () => {
  it("sends one end event per job: completed once, failed once", async () => {
    const h = executorHarness();
    await h.start();
    await h.runNext();
    const failing = executorHarness({ script: { fail: { runChecks: "INTERNAL" } } });
    await failing.start();
    await failing.runNext();
    const ends = ["job.completed", "job.failed", "job.timed-out", "job.cancelled"];
    const endLines = parsedAll().filter((l) => ends.includes(String(l.event)));
    expect(endLines.map((l) => l.event).sort()).toEqual(["job.completed", "job.failed"]);
  });

  it("sends job.first-look once per session, leaving the Retry wait out", async () => {
    const h = executorHarness({ script: { fail: { buildReport: ["INTERNAL"] } } });
    await h.start();
    const failed = await h.runNext();
    expect(failed.state).toBe("failed");
    jest.setSystemTime(Date.now() + 10 * 60_000);
    const retried = await h.operations.store.readSession(h.sessionId);
    expect(retried.ok).toBe(true);
    const { retryJob } = await import("@/units/case-processing/operations/retryJob");
    expect((await retryJob(h.operations, h.sessionId)).ok).toBe(true);
    await h.runNext();
    const firstLooks = logs
      .events("job.first-look")
      .map((l) => JSON.parse(l) as { durationMs: number });
    const reports = logs.events("job.report-ready");
    expect(firstLooks).toHaveLength(1);
    expect(reports).toHaveLength(1);
    expect(firstLooks[0]!.durationMs).toBeLessThan(10 * 60_000);
  });

  it("leaves no minute without a queue gauge while a worker runs", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    const gauges = new Gauges({ store, settings, holder: "w-minutes" });
    const startedAt = Date.now();
    await gauges.start();
    await jest.advanceTimersByTimeAsync(10 * MINUTE);
    gauges.stop();
    const minutes = new Set(
      logs
        .events("case-processing.queue")
        .map((l) =>
          Math.floor((Date.parse((JSON.parse(l) as { time: string }).time) - startedAt) / MINUTE),
        ),
    );
    for (let m = 0; m <= 10; m += 1) expect(minutes.has(m)).toBe(true);
  });

  it("writes no session ID, file ID, page ID or page text on any line of a full job", async () => {
    const h = executorHarness();
    await h.start();
    const job = await h.runNext();
    expect(job.state).toBe("completed");
    const unit = createCaseProcessing({
      store: h.store,
      settings,
      callCounts: new CallCounts({ intervalMs: MINUTE }),
    });
    await unit.progress(h.sessionId);
    await unit.shutdown();
    const text = logs.lines.join("\n");
    expect(logs.lines.length).toBeGreaterThan(5);
    expect(text).not.toContain(h.sessionId);
    expect(text).not.toContain(h.fileId);
    for (const page of h.pages) expect(text).not.toContain(page.pageId);
    expect(text).not.toMatch(/synthetic (failure|bill)/);
    expect(text).toContain(job.jobId);
  });
});
