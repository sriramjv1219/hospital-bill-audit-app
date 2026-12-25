// case-processing code-generation Step 34: the claimer (BR2.4, BR2.5; NFR1.2, NFR14.2;
// reliability-design section 3). Jest's modern fake timers drive the real clock; the in-memory store
// and synthetic sessions only, no bill content. The job run is a stub the test lets go.
import { defaultProcessingSettings } from "@/contracts/server/config/processingConfig";
import type { SessionId } from "@/contracts/types/ids";
import { setLogDestination } from "@/contracts/server/log/logger";
import { systemClock } from "@/units/case-processing/boundary";
import type { ProcessingJobRecord } from "@/units/case-processing/model/records";
import { queuedJob } from "@/units/case-processing/operations/common";
import { InMemoryProcessingStore } from "@/units/case-processing/store/inMemoryStore";
import { Claimer } from "@/units/case-processing/worker/claimer";
import { newId } from "@/contracts/server/ids/newId";
import { newSession } from "../support";

let logged: string[];
beforeEach(() => {
  jest.useFakeTimers();
  logged = [];
  setLogDestination({ write: (line: string) => void logged.push(line) });
});
afterEach(() => {
  setLogDestination(undefined);
  jest.useRealTimers();
});

const settings = defaultProcessingSettings("test");

/** Queues a job for a fresh session with the given queue time, straight into the store. */
async function queue(store: InMemoryProcessingStore, at: number): Promise<SessionId> {
  const sessionId = newSession();
  const job = queuedJob(
    { jobId: newId("JobId"), sessionId, kind: "first", start: { fromStep: "read" } },
    at,
  );
  const answer = await store.sessionStep(sessionId, { actor: "operations", work: true }, () => ({
    result: { ok: true, value: true },
    change: {
      createProcessing: {
        sessionId,
        rulesFromFallback: false,
        photoPagesSeen: false,
        revision: 0,
        createdAt: at,
        idleMs: 0,
      },
      insertJobs: [job],
    },
  }));
  if (!answer.ok) throw new Error("queue failed");
  return sessionId;
}

/** A claimer whose runs wait until the test lets each go. */
function claimerOf(store: InMemoryProcessingStore, over: { beforeClaim?: () => void } = {}) {
  const started: ProcessingJobRecord[] = [];
  const releases = new Map<string, () => void>();
  let maxRunning = 0;
  const claimer = new Claimer({
    store,
    settings,
    holder: "w-claimer",
    clock: systemClock,
    run: (job) =>
      new Promise<void>((resolve) => {
        started.push(job);
        maxRunning = Math.max(maxRunning, claimer.runningJobs);
        releases.set(job.jobId, resolve);
      }),
    ...(over.beforeClaim ? { beforeClaim: over.beforeClaim } : {}),
  });
  return {
    claimer,
    started,
    finish: (job: ProcessingJobRecord) => releases.get(job.jobId)!(),
    get maxRunning() {
      return maxRunning;
    },
  };
}

describe("the claimer (BR2.4, BR2.5)", () => {
  it("[S4] five sessions start within a second: strict queue order, never more than 2 running", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    const t0 = Date.now();
    const order: SessionId[] = [];
    for (let i = 0; i < 5; i += 1) order.push(await queue(store, t0 + i * 100));
    const c = claimerOf(store);
    c.claimer.start();
    await jest.advanceTimersByTimeAsync(10);
    expect(c.started.map((j) => j.sessionId)).toEqual(order.slice(0, 2));
    for (let n = 2; n < 5; n += 1) {
      c.finish(c.started[n - 2]!);
      await jest.advanceTimersByTimeAsync(10);
      expect(c.started.map((j) => j.sessionId)).toEqual(order.slice(0, n + 1));
      expect(c.claimer.runningJobs).toBeLessThanOrEqual(settings.maxConcurrentJobs);
    }
    expect(c.maxRunning).toBe(2);
    c.claimer.stopClaiming();
  });

  it("claims a tie in queue time by jobId", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    const at = Date.now();
    await queue(store, at);
    await queue(store, at);
    const c = claimerOf(store);
    c.claimer.start();
    await jest.advanceTimersByTimeAsync(10);
    const ids = c.started.map((j) => j.jobId);
    expect(ids).toEqual([...ids].sort());
    c.claimer.stopClaiming();
  });

  it("claims the next job at once when a slot frees, without waiting for the 5 s look", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    for (let i = 0; i < 3; i += 1) await queue(store, Date.now() + i);
    const c = claimerOf(store);
    c.claimer.start();
    await jest.advanceTimersByTimeAsync(5);
    expect(c.started).toHaveLength(2);
    c.finish(c.started[0]!);
    await jest.advanceTimersByTimeAsync(5);
    expect(c.started).toHaveLength(3);
    c.claimer.stopClaiming();
  });

  it("finds a job queued without a wake on its next 5 s look", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    const c = claimerOf(store);
    c.claimer.start();
    await jest.advanceTimersByTimeAsync(10);
    await queue(store, Date.now());
    await jest.advanceTimersByTimeAsync(settings.durations.claimLook - 100);
    expect(c.started).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(200);
    expect(c.started).toHaveLength(1);
    c.claimer.stopClaiming();
  });

  it("claims nothing with every slot taken, even when woken", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    for (let i = 0; i < 3; i += 1) await queue(store, Date.now() + i);
    const c = claimerOf(store);
    c.claimer.start();
    await jest.advanceTimersByTimeAsync(5);
    c.claimer.wake();
    await jest.advanceTimersByTimeAsync(settings.durations.claimLook * 3);
    expect(c.started).toHaveLength(2);
    c.claimer.stopClaiming();
  });

  it("starts the lease check before it claims, and not while every slot is taken", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    let checks = 0;
    const c = claimerOf(store, { beforeClaim: () => void (checks += 1) });
    c.claimer.start();
    await jest.advanceTimersByTimeAsync(5);
    expect(checks).toBe(1);
    for (let i = 0; i < 2; i += 1) await queue(store, Date.now() + i);
    c.claimer.wake();
    await jest.advanceTimersByTimeAsync(5);
    const before = checks;
    c.claimer.wake();
    await jest.advanceTimersByTimeAsync(5);
    expect(checks).toBe(before);
    c.claimer.stopClaiming();
  });

  it("stops claiming on stopClaiming, and idle waits for the running jobs", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    await queue(store, Date.now());
    const c = claimerOf(store);
    c.claimer.start();
    await jest.advanceTimersByTimeAsync(5);
    c.claimer.stopClaiming();
    expect(c.claimer.isClaiming).toBe(false);
    await queue(store, Date.now());
    let idle = false;
    const waiting = c.claimer.idle().then(() => void (idle = true));
    await jest.advanceTimersByTimeAsync(settings.durations.claimLook * 2);
    expect(idle).toBe(false);
    expect(c.started).toHaveLength(1);
    c.finish(c.started[0]!);
    await waiting;
    expect(idle).toBe(true);
  });

  it("logs a refused claim by its code only and looks again later", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    await queue(store, Date.now());
    let refused = 0;
    const claimNext = store.claimNext.bind(store);
    store.claimNext = async (holder, lease) => {
      if (refused === 0) {
        refused += 1;
        return { ok: false, error: { code: "STORE_UNAVAILABLE", reason: "synthetic" } };
      }
      return claimNext(holder, lease);
    };
    const c = claimerOf(store);
    c.claimer.start();
    await jest.advanceTimersByTimeAsync(5);
    expect(c.started).toHaveLength(0);
    expect(logged.some((l) => l.includes('"code":"STORE_UNAVAILABLE"'))).toBe(true);
    expect(logged.some((l) => l.includes("synthetic"))).toBe(false);
    await jest.advanceTimersByTimeAsync(settings.durations.claimLook);
    expect(c.started).toHaveLength(1);
    c.claimer.stopClaiming();
  });

  it("logs job.claimed with the wait since the job's latest entry to the queue (R-21)", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    await queue(store, Date.now() - 2_000);
    const c = claimerOf(store);
    c.claimer.start();
    await jest.advanceTimersByTimeAsync(5);
    const claimed = logged.filter((l) => l.includes('"event":"job.claimed"'));
    expect(claimed).toHaveLength(1);
    expect(JSON.parse(claimed[0]!).durationMs).toBeGreaterThanOrEqual(2_000);
    c.claimer.stopClaiming();
  });

  it("writes its holder, a fresh token and a 45 s lease on the claimed job", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    const sessionId = await queue(store, Date.now());
    const c = claimerOf(store);
    c.claimer.start();
    await jest.advanceTimersByTimeAsync(5);
    const view = await store.readSession(sessionId);
    const job = view.ok ? view.value.jobs[0]! : undefined;
    expect(job).toMatchObject({ state: "running", leaseHolder: "w-claimer", leaseToken: 1 });
    expect(job!.leaseExpiresAt! - job!.startedAt!).toBe(settings.durations.lease);
    c.claimer.stopClaiming();
  });

  it("logs a run that throws as a fault and frees its slot", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    await queue(store, Date.now());
    await queue(store, Date.now() + 1);
    let runs = 0;
    const claimer = new Claimer({
      store,
      settings: { ...settings, maxConcurrentJobs: 1 },
      holder: "w-throws",
      run: async () => {
        runs += 1;
        throw new Error("synthetic fault");
      },
    });
    claimer.start();
    await jest.advanceTimersByTimeAsync(10);
    expect(runs).toBe(2);
    expect(logged.some((l) => l.includes('"event":"unit.fault"'))).toBe(true);
    claimer.stopClaiming();
  });
});
