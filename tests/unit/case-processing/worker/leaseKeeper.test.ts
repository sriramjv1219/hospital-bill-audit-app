// case-processing code-generation Step 34: the lease keeper (BR5.1; NFR3.3; reliability-design
// section 3). Jest's fake timers drive the real clock and the in-memory store; synthetic jobs only.
// Also the job run's side: once the keeper fires, a running job stops without writing (BR5.3).
import { defaultProcessingSettings } from "@/contracts/server/config/processingConfig";
import type { JobId } from "@/contracts/types/ids";
import { setLogDestination } from "@/contracts/server/log/logger";
import { systemClock } from "@/units/case-processing/boundary";
import { InMemoryProcessingStore } from "@/units/case-processing/store/inMemoryStore";
import { LeaseKeeper, type LeaseLoss } from "@/units/case-processing/worker/leaseKeeper";
import { WorkerCore } from "@/units/case-processing/worker/workerCore";
import { executorHarness } from "../executor/harness";
import { claim, newSession, operationsContext } from "../support";
import { startJob } from "@/units/case-processing/operations/startJob";

beforeEach(() => {
  jest.useFakeTimers();
  setLogDestination({ write: () => undefined });
});
afterEach(() => {
  setLogDestination(undefined);
  jest.useRealTimers();
});

const settings = defaultProcessingSettings("test");
const d = settings.durations;

/** A running job on a fresh in-memory store with the real (faked) clock. */
async function runningJob(store = new InMemoryProcessingStore({ clock: systemClock })) {
  const { context } = operationsContext({ store });
  const started = await startJob(context, { sessionId: newSession(), from: "bill-model" });
  if (!started.ok) throw new Error("start failed");
  const job = await claim(store);
  return { store, job };
}

function keeperOf(store: InMemoryProcessingStore) {
  const losses: [JobId, LeaseLoss][] = [];
  const keeper = new LeaseKeeper({
    store,
    settings,
    clock: systemClock,
    onLoss: (jobId, loss) => losses.push([jobId, loss]),
  });
  return { keeper, losses };
}

function leaseOf(store: InMemoryProcessingStore, jobId: JobId): number {
  return store.peekJob(jobId)!.leaseExpiresAt!;
}

describe("the lease keeper (BR5.1)", () => {
  it("renews a held lease every 15 s, so a 45 s lease never runs out while the worker works", async () => {
    const { store, job } = await runningJob();
    const { keeper, losses } = keeperOf(store);
    keeper.track(job.jobId, job.leaseToken);
    for (let i = 0; i < 8; i += 1) {
      await jest.advanceTimersByTimeAsync(d.leaseRenew);
      expect(leaseOf(store, job.jobId)).toBeGreaterThan(Date.now() + d.lease - d.leaseRenew - 1);
    }
    expect(await store.expiredJobs(10)).toEqual({ ok: true, value: [] });
    expect(losses).toEqual([]);
    keeper.stop();
  });

  it("fires the stop signal at once when a renewal changes no row (lease taken over)", async () => {
    const { store, job } = await runningJob();
    const { keeper, losses } = keeperOf(store);
    const lease = keeper.track(job.jobId, job.leaseToken);
    // Another worker took the job over: its token moved on.
    jest.setSystemTime(Date.now() + d.lease + 1);
    const taken = await store.takeOver(job.jobId, "w-other", d.lease);
    expect(taken.ok && taken.value).toBeTruthy();
    await keeper.renewAll();
    expect(lease.signal.aborted).toBe(true);
    expect(losses).toEqual([[job.jobId, "lost"]]);
    expect(keeper.size).toBe(0);
  });

  it("tolerates one missed renewal: the next one keeps the lease", async () => {
    let failing = 1;
    const store = new InMemoryProcessingStore({
      clock: systemClock,
      hooks: { fault: (op) => op === "renewLease" && failing-- > 0 },
    });
    const { job } = await runningJob(store);
    const { keeper, losses } = keeperOf(store);
    const lease = keeper.track(job.jobId, job.leaseToken);
    await jest.advanceTimersByTimeAsync(d.leaseRenew);
    expect(lease.signal.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(d.leaseRenew);
    expect(lease.signal.aborted).toBe(false);
    expect(losses).toEqual([]);
    await jest.advanceTimersByTimeAsync(d.selfStop);
    expect(lease.signal.aborted).toBe(false);
    keeper.stop();
  });

  it("stops the job when no renewal has succeeded for 40 s, before the lease's 45 s", async () => {
    const store = new InMemoryProcessingStore({
      clock: systemClock,
      hooks: { fault: (op) => op === "renewLease" },
    });
    const { job } = await runningJob(store);
    const { keeper, losses } = keeperOf(store);
    const lease = keeper.track(job.jobId, job.leaseToken);
    await jest.advanceTimersByTimeAsync(d.selfStop - 1);
    expect(lease.signal.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(lease.signal.aborted).toBe(true);
    expect(losses).toEqual([[job.jobId, "no-renewal"]]);
    expect(d.selfStop).toBeLessThan(d.lease);
  });

  it("stops the job when the store hangs: a renewal still in its tries does not count", async () => {
    const store = new InMemoryProcessingStore({
      clock: systemClock,
      hooks: {
        delay: (op) =>
          op === "renewLease" ? new Promise((r) => setTimeout(r, 10 * d.lease)) : Promise.resolve(),
      },
    });
    const { job } = await runningJob(store);
    const { keeper } = keeperOf(store);
    const lease = keeper.track(job.jobId, job.leaseToken);
    await jest.advanceTimersByTimeAsync(d.selfStop);
    expect(lease.signal.aborted).toBe(true);
  });

  it("release stops renewing without firing the signal; the lease then runs out", async () => {
    const { store, job } = await runningJob();
    const { keeper, losses } = keeperOf(store);
    const lease = keeper.track(job.jobId, job.leaseToken);
    lease.release();
    await jest.advanceTimersByTimeAsync(d.lease + 1);
    expect(lease.signal.aborted).toBe(false);
    expect(losses).toEqual([]);
    const expired = await store.expiredJobs(10);
    expect(expired.ok && expired.value.map((j) => j.jobId)).toEqual([job.jobId]);
  });

  it("renews several jobs side by side, and one lost lease leaves the other kept", async () => {
    const store = new InMemoryProcessingStore({ clock: systemClock });
    const a = (await runningJob(store)).job;
    const b = (await runningJob(store)).job;
    const { keeper } = keeperOf(store);
    const la = keeper.track(a.jobId, a.leaseToken);
    const lb = keeper.track(b.jobId, b.leaseToken + 5);
    await jest.advanceTimersByTimeAsync(d.leaseRenew);
    expect(la.signal.aborted).toBe(false);
    expect(lb.signal.aborted).toBe(true);
    expect(keeper.size).toBe(1);
    keeper.stop();
  });

  it("a second track of the same job replaces the first and stops its holder", async () => {
    const { store, job } = await runningJob();
    const { keeper } = keeperOf(store);
    const first = keeper.track(job.jobId, job.leaseToken);
    const second = keeper.track(job.jobId, job.leaseToken);
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    first.release();
    expect(keeper.size).toBe(1);
    keeper.stop();
  });
});

describe("a job stopped by its lease keeper writes nothing more (BR5.3)", () => {
  it("[S14] a worker whose lease was taken over stops at once and changes nothing", async () => {
    let letGo!: () => void;
    const h = executorHarness({
      script: { gate: { buildBillModel: () => new Promise<void>((r) => (letGo = r)) } },
    });
    const core = new WorkerCore({
      store: h.store,
      settings: h.settings,
      units: h.units,
      holder: "w-slow",
    });
    core.start();
    await h.start("bill-model");
    core.wake();
    await jest.advanceTimersByTimeAsync(10);
    const before = (await h.session()).jobs[0]!;
    expect(before.state).toBe("running");
    // The store sees the lease run out and another worker take it over.
    core.keeper.stop();
    jest.setSystemTime(Date.now() + d.lease + 1);
    const taken = await h.store.takeOver(before.jobId, "w-other", d.lease);
    expect(taken.ok && taken.value?.leaseToken).toBe(before.leaseToken + 1);
    letGo();
    await jest.advanceTimersByTimeAsync(1_000);
    const after = (await h.session()).jobs[0]!;
    expect(after.state).toBe("running");
    expect(after.leaseHolder).toBe("w-other");
    expect(after.steps).toEqual(taken.ok ? taken.value!.steps : []);
    expect(h.calls).not.toContain("recordBillModelResults");
    await core.stop();
  });

  it("stops a job in the middle of a slow call as soon as the keeper finds the lease gone", async () => {
    const h = executorHarness({ script: { delayMs: { buildBillModel: 50_000 } } });
    const core = new WorkerCore({
      store: h.store,
      settings: h.settings,
      units: h.units,
      holder: "w-a",
    });
    core.start();
    await h.start("bill-model");
    core.wake();
    await jest.advanceTimersByTimeAsync(10);
    const job = (await h.session()).jobs[0]!;
    // The store's clock passes the lease and another worker takes the job over; the timers have not
    // fired yet, so the next renewal (at 15 s) is the first to find the token gone.
    jest.setSystemTime(Date.now() + d.lease + 1);
    expect((await h.store.takeOver(job.jobId, "w-other", d.lease)).ok).toBe(true);
    await jest.advanceTimersByTimeAsync(d.leaseRenew);
    expect(core.runningJobs).toBe(0);
    expect(h.calls).not.toContain("recordBillModelResults");
    expect(h.store.peekJob(job.jobId)).toMatchObject({ state: "running", leaseHolder: "w-other" });
    await core.stop();
  });
});
