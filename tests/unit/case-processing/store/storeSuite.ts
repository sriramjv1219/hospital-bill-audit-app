// The shared processing-store suite (code-generation Steps 10 and 14): the same tests on the
// in-memory store (tests/unit/case-processing/store/inMemoryStore.test.ts) and on PostgreSQL
// (tests/db/case-processing/store.test.ts), so both stores keep one behaviour. Durations are short
// and passed in, so the PostgreSQL form waits for real only fractions of a second. Synthetic IDs
// only.
import type { Result } from "@/contracts/types/errors";
import type { JobId, SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import type { ProcessingJobRecord } from "@/units/case-processing/model/records";
import type {
  ProcessingStore,
  SessionChange,
  SessionStepAnswer,
  SessionStepOptions,
  SessionView,
} from "@/units/case-processing/store/store";
import { jobRecord, processingRecord, sessionIdOf } from "./fixtures";

/** What a store suite run is given. */
export interface StoreSuiteContext {
  readonly store: ProcessingStore;
  /** Lets time pass: the fake clock moves on (memory) or the test waits (PostgreSQL). */
  wait(ms: number): Promise<void>;
  /** Called inside a session step between its read and its write; undefined removes it. */
  setBeforeWrite(fn?: (sessionId: SessionId, attempt: number) => Promise<void>): void;
  /** Raises a session's revision outside any step, as a concurrent writer would. */
  interfere(sessionId: SessionId): Promise<void>;
}

const OPS: SessionStepOptions = { actor: "operations", work: true };
const ENDS: SessionStepOptions = { actor: "operations", work: false };
const LEASE = 400;

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`store call failed: ${result.error.code}`);
  return result.value;
}

function decided<T>(answer: SessionStepAnswer<T>): Result<T> {
  if (answer.kind !== "decided") throw new Error(`step ended ${answer.kind}`);
  return answer.result;
}

/** Runs the shared suite against the store `setup` gives. */
export function runStoreSuite(
  label: string,
  setup: () => Promise<StoreSuiteContext>,
  teardown: () => Promise<void> = async () => undefined,
): void {
  describe(`processing store: ${label}`, () => {
    let ctx: StoreSuiteContext;
    let store: ProcessingStore;
    beforeEach(async () => {
      ctx = await setup();
      store = ctx.store;
    });
    afterEach(async () => {
      ctx.setBeforeWrite(undefined);
      await teardown();
    });

    /** Queues a job for a new or existing session, creating its processing record if needed. */
    async function queue(
      sessionId: SessionId,
      over: Partial<ProcessingJobRecord> = {},
    ): Promise<ProcessingJobRecord> {
      const job = jobRecord(sessionId, { queuedAt: store.now(), ...over });
      const answer = value(
        await store.sessionStep(sessionId, OPS, (view) => ({
          result: ok(job.jobId),
          change: {
            ...(view.processing ? {} : { createProcessing: processingRecord(sessionId, view.now) }),
            insertJobs: [job],
          },
        })),
      );
      value(decided(answer));
      return job;
    }

    async function viewOf(sessionId: SessionId): Promise<SessionView> {
      return value(await store.readSession(sessionId));
    }

    it("creates the processing record with a job, and raises the revision on every write", async () => {
      const sessionId = sessionIdOf();
      const job = await queue(sessionId);
      let view = await viewOf(sessionId);
      expect(view.processing?.revision).toBe(0);
      expect(view.jobs.map((j) => j.jobId)).toEqual([job.jobId]);
      value(
        await store.sessionStep(sessionId, ENDS, () => ({
          result: ok(true),
          change: { updateJobs: [{ jobId: job.jobId, patch: { state: "cancelled" } }] },
        })),
      );
      view = await viewOf(sessionId);
      expect(view.processing?.revision).toBe(1);
      expect(view.jobs[0]?.state).toBe("cancelled");
    });

    it("answers without writing when the decision has no change", async () => {
      const sessionId = sessionIdOf();
      await queue(sessionId);
      const answer = value(
        await store.sessionStep(sessionId, OPS, () => ({ result: ok("nothing") })),
      );
      expect(decided(answer)).toEqual(ok("nothing"));
      expect((await viewOf(sessionId)).processing?.revision).toBe(0);
    });

    it("S25: decides again after a changed revision, up to 3 times", async () => {
      const sessionId = sessionIdOf();
      const job = await queue(sessionId);
      let conflicts = 0;
      ctx.setBeforeWrite(async (sid) => {
        if (sid === sessionId && conflicts < 3) {
          conflicts += 1;
          await ctx.interfere(sessionId);
        }
      });
      let decisions = 0;
      const answer = value(
        await store.sessionStep(sessionId, ENDS, () => {
          decisions += 1;
          return {
            result: ok(decisions),
            change: { updateJobs: [{ jobId: job.jobId, patch: { stopRequested: true } }] },
          };
        }),
      );
      expect(decided(answer)).toEqual(ok(4));
      expect((await viewOf(sessionId)).jobs[0]?.stopRequested).toBe(true);
    });

    it("S26: answers STORE_UNAVAILABLE when the revision changes on the fourth try too", async () => {
      const sessionId = sessionIdOf();
      const job = await queue(sessionId);
      ctx.setBeforeWrite(async (sid) => {
        if (sid === sessionId) await ctx.interfere(sessionId);
      });
      const result = await store.sessionStep(sessionId, ENDS, () => ({
        result: ok(true),
        change: { updateJobs: [{ jobId: job.jobId, patch: { stopRequested: true } }] },
      }));
      expect(result.ok ? "OK" : result.error.code).toBe("STORE_UNAVAILABLE");
      ctx.setBeforeWrite(undefined);
      expect((await viewOf(sessionId)).jobs[0]?.stopRequested).toBe(false);
    });

    it("keeps one queued or running and at most one held job per session", async () => {
      const sessionId = sessionIdOf();
      await queue(sessionId);
      const second = await store.sessionStep(sessionId, OPS, () => ({
        result: ok(true),
        change: { insertJobs: [jobRecord(sessionId, { queuedAt: store.now() })] },
      }));
      expect(second.ok ? "OK" : second.error.code).toBe("INTERNAL");
      const held = (n: number) =>
        store.sessionStep(sessionId, OPS, () => ({
          result: ok(n),
          change: {
            insertJobs: [
              jobRecord(sessionId, { state: "held", kind: "follow-up", fromStep: "checks" }),
            ],
          },
        }));
      expect((await held(1)).ok).toBe(true);
      const twoHeld = await held(2);
      expect(twoHeld.ok ? "OK" : twoHeld.error.code).toBe("INTERNAL");
      expect((await viewOf(sessionId)).jobs).toHaveLength(2);
    });

    it("writes nothing in a work step once the session is closed, but still ends jobs", async () => {
      const sessionId = sessionIdOf();
      const job = await queue(sessionId);
      value(await store.closeSession(sessionId, 60_000));
      expect(value(await store.isClosed(sessionId))).toBe(true);
      const work = value(
        await store.sessionStep(sessionId, OPS, () => ({
          result: ok(true),
          change: { insertJobs: [jobRecord(sessionId, { state: "held", kind: "follow-up" })] },
        })),
      );
      expect(work.kind).toBe("closed");
      const end = value(
        await store.sessionStep(sessionId, ENDS, () => ({
          result: ok(true),
          change: { updateJobs: [{ jobId: job.jobId, patch: { state: "cancelled" } }] },
        })),
      );
      expect(end.kind).toBe("decided");
      expect((await viewOf(sessionId)).jobs.map((j) => j.state)).toEqual(["cancelled"]);
    });

    it("S4, BR2.4: claims the oldest queued job first, ties by jobId, never a held one", async () => {
      const base = store.now();
      const [s1, s2, s3, s4] = [sessionIdOf(), sessionIdOf(), sessionIdOf(), sessionIdOf()];
      await queue(s4, { state: "held", queuedAt: undefined, kind: "follow-up" });
      const late = await queue(s1, { queuedAt: base + 30 });
      const tieA = await queue(s2, { queuedAt: base + 10 });
      const tieB = await queue(s3, { queuedAt: base + 10 });
      const ties = [tieA, tieB].sort((a, b) => (a.jobId < b.jobId ? -1 : 1));
      const order: JobId[] = [];
      for (let i = 0; i < 4; i += 1) {
        const claimed = value(await store.claimNext("worker-a", LEASE));
        if (claimed) order.push(claimed.jobId);
      }
      expect(order).toEqual([ties[0].jobId, ties[1].jobId, late.jobId]);
    });

    it("sets running, the holder, a raised token and startedAt on the first claim only", async () => {
      const sessionId = sessionIdOf();
      const job = await queue(sessionId);
      const first = value(await store.claimNext("worker-a", LEASE))!;
      expect(first).toMatchObject({
        jobId: job.jobId,
        state: "running",
        leaseHolder: "worker-a",
        leaseToken: 1,
      });
      expect(first.startedAt).toBeDefined();
      expect(first.leaseExpiresAt! - first.startedAt!).toBeGreaterThan(0);
      // A resume (BR5.2) queues it again keeping startedAt.
      value(
        await store.sessionStep(sessionId, { actor: "operations", work: true }, () => ({
          result: ok(true),
          change: {
            updateJobs: [{ jobId: job.jobId, patch: { state: "queued", resumeCount: 1 } }],
          },
        })),
      );
      await ctx.wait(20);
      const again = value(await store.claimNext("worker-b", LEASE))!;
      expect(again.leaseToken).toBe(2);
      expect(again.startedAt).toBe(first.startedAt);
    });

    it("S14: refuses a stale token's write and renewal, and a write once the session is deleted", async () => {
      const sessionId = sessionIdOf();
      await queue(sessionId);
      const claimed = value(await store.claimNext("worker-a", LEASE))!;
      expect(
        value(await store.writeJob(claimed.jobId, claimed.leaseToken, { failedPages: 1 })),
      ).toBe(true);
      expect(
        value(await store.writeJob(claimed.jobId, claimed.leaseToken - 1, { failedPages: 2 })),
      ).toBe(false);
      expect(value(await store.renewLease(claimed.jobId, claimed.leaseToken, LEASE))).toBe(true);
      expect(value(await store.renewLease(claimed.jobId, 99, LEASE))).toBe(false);
      const fenced = value(
        await store.sessionStep(
          sessionId,
          { actor: "job", work: false, fence: { jobId: claimed.jobId, leaseToken: 99 } },
          () => ({
            result: ok(true),
            change: { updateJobs: [{ jobId: claimed.jobId, patch: { state: "completed" } }] },
          }),
        ),
      );
      expect(fenced.kind).toBe("fenced");
      value(await store.deleteSessionRecords(sessionId));
      expect(
        value(await store.writeJob(claimed.jobId, claimed.leaseToken, { failedPages: 3 })),
      ).toBe(false);
      expect(value(await store.renewLease(claimed.jobId, claimed.leaseToken, LEASE))).toBe(false);
      expect(value(await store.remainingRecords(sessionId))).toBe(0);
    });

    it("S16, S30: pins the rule label once, first writer wins, and only with the current token", async () => {
      const sessionId = sessionIdOf();
      await queue(sessionId);
      const claimed = value(await store.claimNext("worker-a", LEASE))!;
      const first = value(
        await store.pinRuleVersion(claimed.jobId, claimed.leaseToken, sessionId, {
          ruleLibraryVersion: "lib-2026.12.1",
          rulesFromFallback: true,
        }),
      );
      expect(first).toEqual({ ruleLibraryVersion: "lib-2026.12.1", rulesFromFallback: true });
      const second = value(
        await store.pinRuleVersion(claimed.jobId, claimed.leaseToken, sessionId, {
          ruleLibraryVersion: "lib-2026.12.2",
          rulesFromFallback: false,
        }),
      );
      expect(second).toEqual(first);
      expect(
        value(
          await store.pinRuleVersion(claimed.jobId, 0, sessionId, {
            ruleLibraryVersion: "lib-2026.12.3",
            rulesFromFallback: false,
          }),
        ),
      ).toBeNull();
      const view = await viewOf(sessionId);
      expect(view.processing?.ruleLibraryVersion).toBe("lib-2026.12.1");
      expect(view.jobs[0]?.ruleLibraryVersion).toBe("lib-2026.12.1");
    });

    it("S24: ends a job and queues its held follow-up in one worker step", async () => {
      const sessionId = sessionIdOf();
      const front = await queue(sessionId);
      const claimed = value(await store.claimNext("worker-a", LEASE))!;
      const held = jobRecord(sessionId, {
        state: "held",
        kind: "follow-up",
        fromStep: "checks",
        queuedAt: undefined,
      });
      value(
        await store.sessionStep(sessionId, OPS, () => ({
          result: ok(true),
          change: { insertJobs: [held] },
        })),
      );
      const end: SessionChange = {
        processing: { firstLookReadyAt: store.now() },
        updateJobs: [
          { jobId: front.jobId, patch: { state: "completed", finishedAt: store.now() } },
          { jobId: held.jobId, patch: { state: "queued", queuedAt: store.now() } },
        ],
      };
      const answer = value(
        await store.sessionStep(
          sessionId,
          {
            actor: "job",
            work: false,
            fence: { jobId: front.jobId, leaseToken: claimed.leaseToken },
          },
          () => ({ result: ok(true), change: end }),
        ),
      );
      expect(answer.kind).toBe("decided");
      const view = await viewOf(sessionId);
      expect(Object.fromEntries(view.jobs.map((j) => [j.jobId, j.state]))).toEqual({
        [front.jobId]: "completed",
        [held.jobId]: "queued",
      });
      expect(view.processing?.firstLookReadyAt).toBeDefined();
      expect(view.processing?.revision).toBe(2);
    });

    it("refuses a worker's write to another job that is not held, and a write outside its columns", async () => {
      const sessionId = sessionIdOf();
      const front = await queue(sessionId);
      const claimed = value(await store.claimNext("worker-a", LEASE))!;
      const fence = { jobId: front.jobId, leaseToken: claimed.leaseToken };
      const outside = await store.sessionStep(
        sessionId,
        { actor: "job", work: false, fence },
        () => ({
          result: ok(true),
          change: { updateJobs: [{ jobId: front.jobId, patch: { stopRequested: false } }] },
        }),
      );
      expect(outside.ok ? "OK" : outside.error.code).toBe("INTERNAL");
      const insert = await store.sessionStep(
        sessionId,
        { actor: "job", work: false, fence },
        () => ({
          result: ok(true),
          change: { insertJobs: [jobRecord(sessionId, { state: "held", kind: "follow-up" })] },
        }),
      );
      expect(insert.ok ? "OK" : insert.error.code).toBe("INTERNAL");
      const opsWorkerField = await store.sessionStep(sessionId, ENDS, () => ({
        result: ok(true),
        change: {
          updateJobs: [{ jobId: front.jobId, patch: { checkRunId: newId("CheckRunId") } }],
        },
      }));
      expect(opsWorkerField.ok ? "OK" : opsWorkerField.error.code).toBe("INTERNAL");
      const cleared = await store.writeJob(front.jobId, claimed.leaseToken, {
        stopRequested: false,
      });
      expect(cleared.ok ? "OK" : cleared.error.code).toBe("INTERNAL");
    });

    it("never changes a job in a final state", async () => {
      const sessionId = sessionIdOf();
      const job = await queue(sessionId);
      value(
        await store.sessionStep(sessionId, ENDS, () => ({
          result: ok(true),
          change: { updateJobs: [{ jobId: job.jobId, patch: { state: "cancelled" } }] },
        })),
      );
      const reopen = await store.sessionStep(sessionId, ENDS, () => ({
        result: ok(true),
        change: { updateJobs: [{ jobId: job.jobId, patch: { state: "queued" } }] },
      }));
      expect(reopen.ok ? "OK" : reopen.error.code).toBe("STORE_UNAVAILABLE");
      expect((await viewOf(sessionId)).jobs[0]?.state).toBe("cancelled");
    });

    it("counts route calls in a window and starts a new window in place", async () => {
      const sessionId = sessionIdOf();
      expect(value(await store.countRate(sessionId, "start", 300))).toBe(1);
      expect(value(await store.countRate(sessionId, "start", 300))).toBe(2);
      expect(value(await store.countRate(sessionId, "progress", 300))).toBe(1);
      await ctx.wait(350);
      expect(value(await store.countRate(sessionId, "start", 300))).toBe(1);
      value(await store.closeSession(sessionId, 60_000));
      expect(value(await store.countRate(sessionId, "start", 300))).toBe("closed");
      expect(value(await store.remainingRecords(sessionId))).toBe(2);
      value(await store.deleteSessionRecords(sessionId));
      expect(value(await store.remainingRecords(sessionId))).toBe(0);
    });

    it("removes closed-session markers older than their life on the next close", async () => {
      const [old, fresh] = [sessionIdOf(), sessionIdOf()];
      value(await store.closeSession(old, 200));
      await ctx.wait(250);
      value(await store.closeSession(fresh, 200));
      expect(value(await store.isClosed(old))).toBe(false);
      expect(value(await store.isClosed(fresh))).toBe(true);
      value(await store.closeSession(fresh, 200)); // a repeat keeps it
      expect(value(await store.isClosed(fresh))).toBe(true);
    });

    it("lists expired leases and takes a job over once, with a fresh lease and a raised token", async () => {
      const sessionId = sessionIdOf();
      await queue(sessionId);
      const claimed = value(await store.claimNext("worker-a", 150))!;
      expect(value(await store.takeOver(claimed.jobId, "worker-b", LEASE))).toBeNull();
      await ctx.wait(200);
      const expired = value(await store.expiredJobs(10));
      expect(expired.map((j) => j.jobId)).toContain(claimed.jobId);
      const taken = value(await store.takeOver(claimed.jobId, "worker-b", LEASE))!;
      expect(taken).toMatchObject({ leaseHolder: "worker-b", leaseToken: claimed.leaseToken + 1 });
      expect(value(await store.takeOver(claimed.jobId, "worker-c", LEASE))).toBeNull();
      expect(
        value(await store.writeJob(claimed.jobId, claimed.leaseToken, { failedPages: 1 })),
      ).toBe(false);
      expect(value(await store.expiredJobs(10)).map((j) => j.jobId)).not.toContain(claimed.jobId);
    });

    it("finds a held job with nothing in front, and not one waiting behind a job", async () => {
      const [stranded, waiting] = [sessionIdOf(), sessionIdOf()];
      await queue(stranded, { state: "held", kind: "follow-up", queuedAt: undefined });
      await queue(waiting);
      value(
        await store.sessionStep(waiting, OPS, () => ({
          result: ok(true),
          change: { insertJobs: [jobRecord(waiting, { state: "held", kind: "follow-up" })] },
        })),
      );
      const found = value(await store.strandedHeldSessions(100));
      expect(found).toContain(stranded);
      expect(found).not.toContain(waiting);
    });

    it("answers the queue gauge and the running count of one worker", async () => {
      const before = value(await store.queueGauge());
      const sessionId = sessionIdOf();
      await queue(sessionId, { queuedAt: store.now() - 1_000 });
      const gauge = value(await store.queueGauge());
      expect(gauge.queued).toBe(before.queued + 1);
      expect(gauge.oldestAgeMs).toBeGreaterThanOrEqual(1_000);
      const holder = `worker-${newId("JobId").slice(4, 12)}`;
      let claimedOne = false;
      while (!claimedOne) {
        const claimed = value(await store.claimNext(holder, LEASE));
        if (!claimed) break;
        claimedOne = claimed.sessionId === sessionId;
      }
      expect(value(await store.runningCount(holder))).toBeGreaterThanOrEqual(1);
      expect(value(await store.runningCount("nobody"))).toBe(0);
    });

    it("sets photoPagesSeen only with the current token", async () => {
      const sessionId = sessionIdOf();
      await queue(sessionId);
      const claimed = value(await store.claimNext("worker-a", LEASE))!;
      expect(value(await store.markPhotoPagesSeen(claimed.jobId, 0, sessionId))).toBe(false);
      expect((await viewOf(sessionId)).processing?.photoPagesSeen).toBe(false);
      expect(
        value(await store.markPhotoPagesSeen(claimed.jobId, claimed.leaseToken, sessionId)),
      ).toBe(true);
      expect((await viewOf(sessionId)).processing?.photoPagesSeen).toBe(true);
    });

    it("deletes every record of a session and nothing of another", async () => {
      const [gone, kept] = [sessionIdOf(), sessionIdOf()];
      await queue(gone);
      await queue(kept);
      value(await store.countRate(gone, "progress", 60_000));
      expect(value(await store.remainingRecords(gone))).toBe(3);
      value(await store.deleteSessionRecords(gone));
      value(await store.deleteSessionRecords(gone)); // a repeat is harmless
      expect(value(await store.remainingRecords(gone))).toBe(0);
      expect(value(await store.remainingRecords(kept))).toBe(2);
    });
  });
}
