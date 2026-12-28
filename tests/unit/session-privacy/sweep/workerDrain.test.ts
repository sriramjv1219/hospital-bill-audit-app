// Code-generation review-01 R-02: the worker's stop reaches the idle sweep (NFR3.13; case-processing
// NFR3.5). The real `session-idle-sweep` job, built by the unit on the in-memory session store, is
// registered on case-processing's real `ProcessingWorker`, and the worker is stopped through
// `drain()`, as its entry point does on SIGTERM. Once the drain starts the sweep claims no new
// session and starts no new attempt; the attempts already in flight finish, are recorded and
// release their claims, and the drain ends long before the run's 45 s window. Jest's fake clock;
// stub case-processing parts and owners; synthetic sessions only.
import type { SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { InMemoryRunLock } from "@/contracts/server/jobs/runLock";
import { ProcessingWorker } from "@/units/case-processing/worker/processingWorker";
import { executorHarness } from "../../case-processing/executor/harness";
import { harness, type Harness } from "../service/harness";

const S = 1_000;

let h: Harness;
afterEach(() => h.stop());

/** An ENDING session without a claim, as the marking pass leaves it. */
async function endingSession(): Promise<SessionId> {
  const sessionId = await h.start();
  const marked = await h.memory.markEnding(sessionId, { reason: "idle", now: Date.now() });
  if (!marked.ok || marked.value.kind !== "marked") throw new Error("markEnding");
  return sessionId;
}

function workerWithSweep() {
  const cp = executorHarness();
  const lock = new InMemoryRunLock({
    leaseMs: cp.settings.durations.runLockLease,
    dueToleranceMs: cp.settings.durations.dueTolerance,
  });
  const worker = new ProcessingWorker({
    store: cp.store,
    rows: cp.store,
    lock,
    settings: cp.settings,
    composition: {
      units: cp.units,
      scheduledJobs: async () => ok([h.unit.service.idleSweep]),
    },
    workerId: "w-sweep-drain",
    release: "v-test",
  });
  return { worker, lock };
}

describe("the worker's drain stops the idle sweep (NFR3.13; review-01 R-02)", () => {
  it("claims no new session and starts no new attempt once drain() starts; in-flight attempts are recorded", async () => {
    h = harness();
    // Twelve endings, more than the run's 10 slots; every owner deletion hangs to its 10 s limit.
    h.stubs.owners["case-processing"].behaviour = "hang";
    const sessions: SessionId[] = [];
    for (let i = 0; i < 12; i += 1) sessions.push(await endingSession());
    const { worker, lock } = workerWithSweep();
    expect((await worker.start()).ok).toBe(true);
    await h.advance(3 * S); // the first 10 sessions' owner attempts are in flight
    const ownerCallsAtStop = h.stubs.owners["case-processing"].calls;
    expect(ownerCallsAtStop).toBe(10);
    const drainStartedAt = Date.now();
    let outcome: string | undefined;
    const draining = worker.drain().then((o) => void (outcome = o));
    for (let waited = 0; outcome === undefined && waited < 60 * S; waited += 50) {
      await h.advance(50);
    }
    await draining;
    expect(outcome).toBe("idle");
    // The run returned once its in-flight attempts ended at their 10 s limit, not at 45 s.
    expect(Date.now() - drainStartedAt).toBeLessThanOrEqual(10 * S);
    expect(h.stubs.owners["case-processing"].calls).toBe(ownerCallsAtStop);
    let attempted = 0;
    let neverAttempted = 0;
    for (const sessionId of sessions) {
      const read = await h.memory.readSession(sessionId);
      if (!read.ok || !read.value) throw new Error("read");
      const { session, ownerAttempts } = read.value;
      expect(session.state).toBe("ENDING");
      expect(session.claimUntil).toBeUndefined();
      if (session.ending?.lastAttemptAt === undefined) neverAttempted += 1;
      else {
        attempted += 1;
        expect(ownerAttempts["case-processing"]).toBe(1);
      }
    }
    expect([attempted, neverAttempted]).toEqual([10, 2]);
    // The sweep's run lock was finished when the run returned.
    expect(lock.holderOf("session-idle-sweep")).toBeUndefined();
  });
});
