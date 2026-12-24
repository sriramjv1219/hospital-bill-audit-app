// case-processing code-generation Step 39: the gauges, the heartbeat and the health check (BR8.1;
// NFR18.1 to NFR18.3, NFR7.9; observability-design sections 1, 3 and 4). Jest's fake timers drive
// the real clock; the in-memory store holds the heartbeat rows. Log lines are checked for the closed
// fields only: counts and durations, never an ID on a gauge.
import {
  defaultProcessingSettings,
  readProcessingSettings,
} from "@/contracts/server/config/processingConfig";
import { systemClock } from "@/units/case-processing/boundary";
import { startJob } from "@/units/case-processing/operations/startJob";
import { InMemoryProcessingStore } from "@/units/case-processing/store/inMemoryStore";
import { Gauges, QUEUE_AGE_ALERT_GAP_MS } from "@/units/case-processing/worker/gauges";
import { isHealthy, startHealthCheck } from "@/units/case-processing/worker/healthCheck";
import { BEATS_PER_CLEANUP, Heartbeat } from "@/units/case-processing/worker/heartbeat";
import { claim, newSession, operationsContext } from "../support";
import { captureLogs } from "./workerHarness";

let logs: ReturnType<typeof captureLogs>;
beforeEach(() => {
  jest.useFakeTimers();
  logs = captureLogs();
});
afterEach(() => {
  logs.stop();
  jest.useRealTimers();
});

const settings = defaultProcessingSettings("test");
const d = settings.durations;
const parsed = (name: string) =>
  logs.events(name).map((l) => JSON.parse(l) as Record<string, unknown>);

async function queueOne(store: InMemoryProcessingStore) {
  const { context } = operationsContext({ store });
  const started = await startJob(context, { sessionId: newSession(), from: "bill-model" });
  if (!started.ok) throw new Error("start failed");
}

describe("the gauges (BR8.1; NFR18.1)", () => {
  it("sends the queue and running gauges at once and every 60 s", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    const gauges = new Gauges({ store, settings, holder: "w-g" });
    await gauges.start();
    await jest.advanceTimersByTimeAsync(3 * d.gauges);
    expect(logs.events("case-processing.queue")).toHaveLength(4);
    expect(logs.events("case-processing.running")).toHaveLength(4);
    gauges.stop();
    await jest.advanceTimersByTimeAsync(3 * d.gauges);
    expect(logs.events("case-processing.queue")).toHaveLength(4);
  });

  it("counts queued jobs and the oldest one's age, and this worker's running jobs", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    await queueOne(store);
    await queueOne(store);
    await queueOne(store);
    await claim(store, "w-g");
    jest.setSystemTime(Date.now() + 20_000);
    await new Gauges({ store, settings, holder: "w-g" }).send();
    expect(parsed("case-processing.queue")[0]).toMatchObject({ count: 2, durationMs: 20_000 });
    expect(parsed("case-processing.running")[0]).toMatchObject({ count: 1 });
  });

  it("carries no ID on a gauge", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    await queueOne(store);
    await new Gauges({ store, settings, holder: "w-g" }).send();
    for (const line of [
      ...logs.events("case-processing.queue"),
      ...logs.events("case-processing.running"),
    ]) {
      expect(line).not.toMatch(/job_|ses_|fil_|w-g/);
    }
  });

  it("raises the queue-age alert past the threshold, and not at it", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    await queueOne(store);
    const gauges = new Gauges({ store, settings, holder: "w-g" });
    jest.setSystemTime(Date.now() + settings.queueAgeAlertMs);
    await gauges.send();
    expect(logs.events("alert.case-processing.queue-age")).toHaveLength(0);
    jest.setSystemTime(Date.now() + 1);
    await gauges.send();
    expect(logs.events("alert.case-processing.queue-age")).toHaveLength(1);
  });

  it("raises the queue-age alert at most once per 5 minutes per worker", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    await queueOne(store);
    const gauges = new Gauges({ store, settings, holder: "w-g" });
    jest.setSystemTime(Date.now() + settings.queueAgeAlertMs + 1);
    await gauges.start();
    await jest.advanceTimersByTimeAsync(QUEUE_AGE_ALERT_GAP_MS - 1);
    expect(logs.events("alert.case-processing.queue-age")).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(d.gauges);
    expect(logs.events("alert.case-processing.queue-age")).toHaveLength(2);
    gauges.stop();
  });

  it("logs a store failure by its code and still sends the running gauge", async () => {
    const store = new InMemoryProcessingStore({
      clock: systemClock,
      hooks: { fault: (op) => op === "queueGauge" },
    });
    await new Gauges({ store, settings, holder: "w-g" }).send();
    expect(logs.events("case-processing.queue")).toHaveLength(0);
    expect(logs.events("case-processing.running")).toHaveLength(1);
    expect(logs.lines.some((l) => l.includes('"code":"STORE_UNAVAILABLE"'))).toBe(true);
  });

  it("an empty queue answers age 0 and raises nothing", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    await new Gauges({ store, settings, holder: "w-g" }).send();
    expect(parsed("case-processing.queue")[0]).toMatchObject({ count: 0, durationMs: 0 });
    expect(logs.events("alert.case-processing.queue-age")).toHaveLength(0);
  });
});

describe("the gauges: more cases", () => {
  it("counts only this worker's running jobs", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    await queueOne(store);
    await queueOne(store);
    await claim(store, "w-g");
    await claim(store, "w-other");
    await new Gauges({ store, settings, holder: "w-g" }).send();
    expect(parsed("case-processing.running")[0]).toMatchObject({ count: 1 });
  });

  it("start answers once the first round was sent", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    const gauges = new Gauges({ store, settings, holder: "w-g" });
    await gauges.start();
    expect(logs.events("case-processing.queue")).toHaveLength(1);
    gauges.stop();
  });

  it("a second start keeps one timer", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    const gauges = new Gauges({ store, settings, holder: "w-g" });
    await gauges.start();
    await gauges.start();
    await jest.advanceTimersByTimeAsync(d.gauges);
    expect(logs.events("case-processing.queue")).toHaveLength(3);
    gauges.stop();
    gauges.stop();
  });

  it("honours a lower queue-age threshold setting (30 s)", async () => {
    const low = readProcessingSettings({ profile: "test", queueAgeAlertSeconds: "30" });
    if (!low.ok) throw new Error("settings");
    const store = new InMemoryProcessingStore({ clock: systemClock });
    await queueOne(store);
    jest.setSystemTime(Date.now() + 30_001);
    await new Gauges({ store, settings: low.value, holder: "w-g" }).send();
    expect(logs.events("alert.case-processing.queue-age")).toHaveLength(1);
  });

  it("the queue-age alert carries the age only, no ID", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    await queueOne(store);
    jest.setSystemTime(Date.now() + settings.queueAgeAlertMs + 5_000);
    await new Gauges({ store, settings, holder: "w-g" }).send();
    const [alert] = logs.events("alert.case-processing.queue-age");
    expect(JSON.parse(alert!)).toMatchObject({ durationMs: settings.queueAgeAlertMs + 5_000 });
    expect(alert).not.toMatch(/job_|ses_|w-g/);
  });

  it("at the 1/10 time scale the gauges come every 6 s", async () => {
    const scaled = readProcessingSettings({ profile: "test", timeScale: "0.1" });
    if (!scaled.ok) throw new Error("settings");
    const store = new InMemoryProcessingStore({ clock: systemClock });
    const gauges = new Gauges({ store, settings: scaled.value, holder: "w-g" });
    await gauges.start();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(logs.events("case-processing.queue")).toHaveLength(11);
    gauges.stop();
  });

  it("a failing running count is logged by its code and the queue gauge still goes", async () => {
    const store = new InMemoryProcessingStore({
      clock: systemClock,
      hooks: { fault: (op) => op === "runningCount" },
    });
    await new Gauges({ store, settings, holder: "w-g" }).send();
    expect(logs.events("case-processing.queue")).toHaveLength(1);
    expect(logs.events("case-processing.running")).toHaveLength(0);
  });

  it("the next minute's gauge shows a queue drained meanwhile", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    await queueOne(store);
    const gauges = new Gauges({ store, settings, holder: "w-g" });
    await gauges.start();
    await claim(store, "w-g");
    await jest.advanceTimersByTimeAsync(d.gauges);
    expect(parsed("case-processing.queue").map((g) => g.count)).toEqual([1, 0]);
    gauges.stop();
  });
});

describe("the heartbeat (NFR18.3)", () => {
  function heartbeatOf(
    store = new InMemoryProcessingStore({ clock: systemClock }),
    workerId = "w-h",
  ) {
    return { store, beat: new Heartbeat({ rows: store, settings, workerId, release: "v1.2.3" }) };
  }

  it("beats at once and every 30 s, sending the live worker count with each beat", async () => {
    const { beat } = heartbeatOf();
    await beat.start();
    await jest.advanceTimersByTimeAsync(3 * d.heartbeat);
    expect(parsed("case-processing.workers")).toEqual(
      Array.from({ length: 4 }, () => expect.objectContaining({ count: 1 })),
    );
    await beat.stop();
  });

  it("counts only rows beaten within the 90 s window", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    const a = heartbeatOf(store, "w-a").beat;
    const b = heartbeatOf(store, "w-b").beat;
    await a.beat();
    await b.beat();
    expect(await store.liveWorkers(d.liveWindow)).toEqual({ ok: true, value: 2 });
    jest.setSystemTime(Date.now() + d.liveWindow);
    await a.beat();
    expect(parsed("case-processing.workers").at(-1)).toMatchObject({ count: 1 });
  });

  it("deletes its own row at exit, so the live count drops at once", async () => {
    const { store, beat } = heartbeatOf();
    await beat.start();
    await beat.stop();
    expect(await store.liveWorkers(d.liveWindow)).toEqual({ ok: true, value: 0 });
  });

  it("writes registeredAt only once every registration succeeded", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    const beats: unknown[] = [];
    const rows = Object.assign(Object.create(store) as InMemoryProcessingStore, {
      beat: async (row: unknown) => {
        beats.push(row);
        return store.beat(row as never);
      },
    });
    const beat = new Heartbeat({ rows, settings, workerId: "w-r", release: "v1" });
    await beat.beat();
    beat.markRegistered();
    await beat.beat();
    expect(beats[0]).not.toHaveProperty("registeredAt");
    expect(beats[1]).toHaveProperty("registeredAt");
    expect(beats[1]).toMatchObject({ workerId: "w-r", release: "v1" });
  });

  it("deletes rows stale for a day on its first beat and once per hour after", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    let cleanups = 0;
    const remove = store.removeStaleWorkers.bind(store);
    store.removeStaleWorkers = async (age) => {
      cleanups += 1;
      return remove(age);
    };
    const { beat } = heartbeatOf(store);
    await beat.start();
    await jest.advanceTimersByTimeAsync(BEATS_PER_CLEANUP * d.heartbeat);
    expect(cleanups).toBe(2);
    await beat.stop();
  });

  it("a failed write leaves lastBeatOkAt unchanged and is logged by its code", async () => {
    let failing = false;
    const store = new InMemoryProcessingStore({
      clock: systemClock,
      hooks: { fault: (op) => failing && op === "beat" },
    });
    const { beat } = heartbeatOf(store);
    await beat.beat();
    const okAt = beat.lastBeatOkAt;
    failing = true;
    jest.setSystemTime(Date.now() + 1_000);
    await beat.beat();
    expect(beat.lastBeatOkAt).toBe(okAt);
    expect(logs.lines.some((l) => l.includes('"code":"STORE_UNAVAILABLE"'))).toBe(true);
  });
});

describe("the health check (NFR7.9)", () => {
  it("is healthy while the last heartbeat write is under 90 s old", () => {
    const now = Date.now();
    expect(isHealthy({ lastBeatOkAt: () => now - d.liveWindow + 1, windowMs: d.liveWindow })).toBe(
      true,
    );
    expect(isHealthy({ lastBeatOkAt: () => now - d.liveWindow, windowMs: d.liveWindow })).toBe(
      false,
    );
    expect(isHealthy({ lastBeatOkAt: () => undefined, windowMs: d.liveWindow })).toBe(false);
  });

  it("answers 200, 503 and 404 with a fixed word, no data and no-store", async () => {
    jest.useRealTimers();
    let beatAt: number | undefined = Date.now();
    const server = await startHealthCheck(0, {
      lastBeatOkAt: () => beatAt,
      windowMs: d.liveWindow,
    });
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const healthy = await fetch(`http://127.0.0.1:${port}/health`);
      expect(healthy.status).toBe(200);
      expect(healthy.headers.get("cache-control")).toBe("no-store");
      expect(await healthy.text()).toBe("healthy");
      beatAt = undefined;
      const sick = await fetch(`http://127.0.0.1:${port}/health`);
      expect(sick.status).toBe(503);
      expect(await sick.text()).toBe("unhealthy");
      const other = await fetch(`http://127.0.0.1:${port}/jobs`);
      expect(other.status).toBe(404);
      const posted = await fetch(`http://127.0.0.1:${port}/health`, { method: "POST" });
      expect(posted.status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
