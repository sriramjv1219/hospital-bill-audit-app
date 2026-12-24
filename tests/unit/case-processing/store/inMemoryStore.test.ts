// case-processing code-generation Step 10: the shared store suite on the in-memory store, plus the
// in-memory store's own hooks. A fake clock stands in for time; nothing waits for real.
import type { SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { InMemoryProcessingStore } from "@/units/case-processing/store/inMemoryStore";
import { jobRecord, processingRecord, sessionIdOf } from "./fixtures";
import { runStoreSuite } from "./storeSuite";

function fakeClock(start = 1_700_000_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => void (now += ms) };
}

let beforeWrite: ((sessionId: SessionId, attempt: number) => Promise<void>) | undefined;

runStoreSuite("in memory", async () => {
  const clock = fakeClock();
  const store = new InMemoryProcessingStore({
    clock,
    hooks: {
      delay: async (op, sessionId, attempt) => {
        if (op === "sessionStep.write" && sessionId && beforeWrite) {
          await beforeWrite(sessionId, attempt ?? 0);
        }
      },
    },
  });
  return {
    store,
    wait: async (ms) => clock.advance(ms),
    setBeforeWrite: (fn) => {
      beforeWrite = fn;
    },
    interfere: async (sessionId) => store.bumpRevision(sessionId),
  };
});

describe("in-memory store hooks and guards", () => {
  it("answers STORE_UNAVAILABLE for a faulted call and writes nothing", async () => {
    const sessionId = sessionIdOf();
    const store = new InMemoryProcessingStore({
      hooks: { fault: (op) => op === "sessionStep.write" },
    });
    const result = await store.sessionStep(
      sessionId,
      { actor: "operations", work: true },
      (view) => ({
        result: ok(true),
        change: {
          createProcessing: processingRecord(sessionId, view.now),
          insertJobs: [jobRecord(sessionId)],
        },
      }),
    );
    expect(result.ok ? "OK" : result.error.code).toBe("STORE_UNAVAILABLE");
    const view = await store.readSession(sessionId);
    expect(view.ok && view.value.jobs).toEqual([]);
  });

  it("refuses a work step by the job role and a decision that throws", async () => {
    const store = new InMemoryProcessingStore();
    const sessionId = sessionIdOf();
    const work = await store.sessionStep(sessionId, { actor: "job", work: true }, () => ({
      result: ok(true),
    }));
    expect(work.ok ? "OK" : work.error.code).toBe("INTERNAL");
    const thrown = await store.sessionStep(sessionId, { actor: "operations", work: false }, () => {
      throw new Error("synthetic");
    });
    expect(thrown.ok ? "OK" : thrown.error.code).toBe("INTERNAL");
  });

  it("returns copies, so a caller cannot change stored records", async () => {
    const store = new InMemoryProcessingStore();
    const sessionId = sessionIdOf();
    await store.sessionStep(sessionId, { actor: "operations", work: true }, (view) => ({
      result: ok(true),
      change: {
        createProcessing: processingRecord(sessionId, view.now),
        insertJobs: [jobRecord(sessionId, { queuedAt: view.now })],
      },
    }));
    const first = await store.readSession(sessionId);
    if (!first.ok) throw new Error("read failed");
    (first.value.jobs[0] as { failedPages: number }).failedPages = 9;
    const second = await store.readSession(sessionId);
    expect(second.ok && second.value.jobs[0]?.failedPages).toBe(0);
  });

  it("keeps heartbeat rows, counts the live ones and removes stale rows", async () => {
    const clock = fakeClock();
    const store = new InMemoryProcessingStore({ clock });
    await store.beat({ workerId: "w1", release: "r1", startedAt: clock.now() });
    clock.advance(60_000);
    await store.beat({ workerId: "w2", release: "r1", startedAt: clock.now() });
    clock.advance(40_000);
    expect(await store.liveWorkers(90_000)).toEqual(ok(1));
    await store.removeWorker("w2");
    expect(await store.liveWorkers(90_000)).toEqual(ok(0));
    clock.advance(86_400_000);
    expect(await store.removeStaleWorkers(86_400_000)).toEqual(ok(1));
  });
});
