// Step 14: the PostgreSQL store's own behaviour beyond the shared suite (TS-1, TS-2; NFR1.3, NFR3.8,
// NFR7.1, NFR7.6, NFR14.3, NFR14.5, NFR14.6; security-design sections 1 to 4; performance-design
// sections 2 and 4). Synthetic data only.
import { Pool } from "pg";
import type { Result } from "@/contracts/types/errors";
import type { JobId, SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import { createOperationsClient } from "@/units/case-processing/store/pg/operationsClient";
import { createJobClient } from "@/units/case-processing/store/pg/jobClient";
import {
  createPgProcessingStore,
  PgProcessingStore,
} from "@/units/case-processing/store/pg/pgStore";
import { createProcessingPool } from "@/units/case-processing/store/pg/pool";
import type { ProcessingStore, SessionStepOptions } from "@/units/case-processing/store/store";
import {
  jobRecord,
  processingRecord,
  sessionIdOf,
} from "../../unit/case-processing/store/fixtures";
import { createCpTestDatabase, describeDb, sqlState, type CpTestDatabase } from "./cpDbHarness";
import { createTestStore, emptyTables, TEST_BACKOFFS_MS, type TestStore } from "./pgStoreHarness";

jest.setTimeout(120_000);

const OPS: SessionStepOptions = { actor: "operations", work: true };
const ENDS: SessionStepOptions = { actor: "operations", work: false };
const LEASE = 2_000;

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`store call failed: ${result.error.code}`);
  return result.value;
}

async function queue(store: ProcessingStore, sessionId: SessionId, queuedAt: number) {
  const job = jobRecord(sessionId, { queuedAt });
  const answer = value(
    await store.sessionStep(sessionId, OPS, (view) => ({
      result: ok(job.jobId),
      change: {
        ...(view.processing ? {} : { createProcessing: processingRecord(sessionId, view.now) }),
        insertJobs: [job],
      },
    })),
  );
  if (answer.kind !== "decided") throw new Error(`queue ended ${answer.kind}`);
  return job;
}

describeDb("case-processing PostgreSQL store", () => {
  let db: CpTestDatabase;
  let built: TestStore;
  let store: PgProcessingStore;
  let admin: Pool;
  beforeAll(async () => {
    db = await createCpTestDatabase();
    built = await createTestStore(db);
    store = built.store;
    admin = db.admin();
  });
  afterAll(async () => {
    await built.end();
    await db.drop();
  });
  beforeEach(async () => {
    await emptyTables(db);
  });

  it("S4, NFR1.3: three workers claim 30 jobs, each exactly once, each in queue order", async () => {
    const base = store.now() - 60_000;
    const queued: JobId[] = [];
    for (let i = 0; i < 30; i += 1) {
      queued.push((await queue(store, sessionIdOf(), base + i * 10)).jobId);
    }
    const workers = await Promise.all([0, 1, 2].map(() => createTestStore(db)));
    try {
      const claimed = await Promise.all(
        workers.map(async (worker, index) => {
          const mine: JobId[] = [];
          for (;;) {
            const job = value(await worker.store.claimNext(`worker-${index}`, LEASE));
            if (!job) return mine;
            mine.push(job.jobId);
          }
        }),
      );
      const all = claimed.flat();
      expect(all).toHaveLength(30);
      expect(new Set(all).size).toBe(30);
      for (const mine of claimed) {
        const positions = mine.map((id) => queued.indexOf(id));
        expect(positions).toEqual([...positions].sort((a, b) => a - b));
      }
    } finally {
      await Promise.all(workers.map((worker) => worker.end()));
    }
  });

  it("skips a queued job another transaction has locked, and never a held one (SKIP LOCKED)", async () => {
    const first = await queue(store, sessionIdOf(), store.now() - 2_000);
    const second = await queue(store, sessionIdOf(), store.now() - 1_000);
    const locker = await admin.connect();
    try {
      await locker.query("BEGIN");
      await locker.query(
        "SELECT 1 FROM case_processing.processing_job WHERE job_id = $1 FOR UPDATE",
        [first.jobId],
      );
      const claimed = value(await store.claimNext("worker-a", LEASE));
      expect(claimed?.jobId).toBe(second.jobId);
      await locker.query("COMMIT");
    } finally {
      locker.release();
    }
    expect(value(await store.claimNext("worker-a", LEASE))?.jobId).toBe(first.jobId);
    expect(value(await store.claimNext("worker-a", LEASE))).toBeNull();
  });

  it("performs each role's matrix writes, and the database refuses one outside the list", async () => {
    const sessionId = sessionIdOf();
    const job = await queue(store, sessionId, store.now());
    // cp_operations: cancel's stopRequested, the rate count, the marker.
    value(
      await store.sessionStep(sessionId, ENDS, () => ({
        result: ok(true),
        change: { updateJobs: [{ jobId: job.jobId, patch: { stopRequested: true } }] },
      })),
    );
    expect(value(await store.countRate(sessionId, "progress", 60_000))).toBe(1);
    // cp_job: the claim, a fenced write, the rule pin, photo pages seen, a lease renewal.
    const claimed = value(await store.claimNext("worker-a", LEASE))!;
    expect(
      value(
        await store.writeJob(job.jobId, claimed.leaseToken, {
          currentStep: "read",
          runFileIds: [],
        }),
      ),
    ).toBe(true);
    expect(
      value(
        await store.pinRuleVersion(job.jobId, claimed.leaseToken, sessionId, {
          ruleLibraryVersion: "lib-2026.12.1",
          rulesFromFallback: false,
        }),
      ),
    ).toEqual({ ruleLibraryVersion: "lib-2026.12.1", rulesFromFallback: false });
    expect(value(await store.markPhotoPagesSeen(job.jobId, claimed.leaseToken, sessionId))).toBe(
      true,
    );
    expect(value(await store.renewLease(job.jobId, claimed.leaseToken, LEASE))).toBe(true);
    // Outside the lists, refused by the database itself.
    expect(
      await sqlState(
        built.operations.pool,
        "UPDATE case_processing.processing_job SET started_at = now() WHERE job_id = $1",
        [job.jobId],
      ),
    ).toBe("42501");
    expect(
      await sqlState(
        built.job!.pool,
        "UPDATE case_processing.processing_job SET stop_requested = false WHERE job_id = $1",
        [job.jobId],
      ),
    ).toBe("42501");
    const row = await admin.query(
      "SELECT stop_requested FROM case_processing.processing_job WHERE job_id = $1",
      [job.jobId],
    );
    expect(row.rows[0].stop_requested).toBe(true);
  });

  it("S14: a stale worker's writes change nothing after a takeover", async () => {
    const sessionId = sessionIdOf();
    const job = await queue(store, sessionId, store.now());
    const stale = value(await store.claimNext("worker-a", 100))!;
    await new Promise((resolve) => setTimeout(resolve, 150));
    const taken = value(await store.takeOver(job.jobId, "worker-b", LEASE))!;
    expect(taken.leaseToken).toBe(stale.leaseToken + 1);
    const before = await admin.query(
      "SELECT failed_pages, lease_holder, lease_token FROM case_processing.processing_job WHERE job_id = $1",
      [job.jobId],
    );
    expect(value(await store.writeJob(job.jobId, stale.leaseToken, { failedPages: 9 }))).toBe(
      false,
    );
    expect(value(await store.renewLease(job.jobId, stale.leaseToken, LEASE))).toBe(false);
    const fenced = value(
      await store.sessionStep(
        sessionId,
        { actor: "job", work: false, fence: { jobId: job.jobId, leaseToken: stale.leaseToken } },
        () => ({
          result: ok(true),
          change: { updateJobs: [{ jobId: job.jobId, patch: { state: "completed" } }] },
        }),
      ),
    );
    expect(fenced.kind).toBe("fenced");
    const after = await admin.query(
      "SELECT failed_pages, lease_holder, lease_token FROM case_processing.processing_job WHERE job_id = $1",
      [job.jobId],
    );
    expect(after.rows).toEqual(before.rows);
  });

  it("security-design section 3: a startJob held open after its marker check, then deletion, leaves no row", async () => {
    const sessionId = sessionIdOf();
    let release!: () => void;
    let reached!: () => void;
    const atWrite = new Promise<void>((resolve) => (reached = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    const held = await createTestStore(db, {
      hooks: {
        beforeWrite: async () => {
          reached();
          await gate;
        },
      },
    });
    try {
      const starting = queue(held.store, sessionId, held.store.now());
      await atWrite;
      let closed = false;
      const closing = store.closeSession(sessionId, 60_000).then((result) => {
        closed = true;
        return result;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(closed).toBe(false); // deletion step 1 waits on the session lock
      release();
      await starting;
      expect((await closing).ok).toBe(true);
      value(await store.deleteSessionRecords(sessionId));
      expect(value(await store.remainingRecords(sessionId))).toBe(0);
      const late = value(
        await store.sessionStep(sessionId, OPS, (view) => ({
          result: ok(true),
          change: {
            createProcessing: processingRecord(sessionId, view.now),
            insertJobs: [jobRecord(sessionId, { queuedAt: view.now })],
          },
        })),
      );
      expect(late.kind).toBe("closed");
      expect(value(await store.remainingRecords(sessionId))).toBe(0);
    } finally {
      release();
      await held.end();
    }
  });

  it("refuses a plain connection when TLS is required (NFR7.1)", async () => {
    const plain = createOperationsClient({
      process: "app",
      operationsDatabaseUrl: await db.urlFor("cp_operations"),
    });
    expect(plain.ok ? "OK" : plain.error.code).toBe("VALIDATION_FAILED");
    const url = new URL(await db.urlFor("cp_operations"));
    url.searchParams.set("sslmode", "verify-full");
    const tls = createOperationsClient({ process: "app", operationsDatabaseUrl: url.toString() });
    expect(tls.ok).toBe(true);
    if (!tls.ok) return;
    const sleeps: number[] = [];
    const refused = await createPgProcessingStore({
      operations: tls.value,
      backoffsMs: TEST_BACKOFFS_MS,
      sleep: async (ms) => void sleeps.push(ms),
    });
    await tls.value.pool.end();
    expect(refused.ok ? "OK" : refused.error.code).toBe("STORE_UNAVAILABLE");
    expect(sleeps).toEqual(TEST_BACKOFFS_MS);
  });

  it("refuses a bad connection string, a wrong role's pool and a job pool outside the worker", async () => {
    expect(createProcessingPool("cp_job", { connectionString: "not a url", max: 1 }).ok).toBe(
      false,
    );
    expect(
      createProcessingPool("cp_job", {
        connectionString: "mysql://h/db",
        max: 1,
        allowPlainConnection: true,
      }).ok,
    ).toBe(false);
    expect(
      createJobClient(
        { process: "app", jobDatabaseUrl: await db.urlFor("cp_job") },
        { allowPlainConnection: true },
      ).ok,
    ).toBe(false);
    expect(createOperationsClient({ process: "app" }).ok).toBe(false);
    expect(() => new PgProcessingStore({ operations: built.job! })).toThrow(/cp_operations/);
  });

  it("answers INTERNAL for every job-role call in the app process, which holds no cp_job pool", async () => {
    const app = await createTestStore(db, { job: false });
    try {
      const code = (r: Result<unknown>) => (r.ok ? "OK" : r.error.code);
      expect(code(await app.store.claimNext("w", LEASE))).toBe("INTERNAL");
      expect(code(await app.store.writeJob("job_x" as JobId, 1, { failedPages: 1 }))).toBe(
        "INTERNAL",
      );
      expect(
        code(
          await app.store.sessionStep(sessionIdOf(), { actor: "job", work: false }, () => ({
            result: ok(true),
          })),
        ),
      ).toBe("INTERNAL");
      expect(code(await app.store.queueGauge())).toBe("OK");
    } finally {
      await app.end();
    }
  });

  it("answers INTERNAL, without trying again, for a write the database refuses", async () => {
    const sleeps: number[] = [];
    const strict = await createTestStore(db, { sleep: async (ms) => void sleeps.push(ms) });
    try {
      const sessionId = sessionIdOf();
      const bad = await strict.store.sessionStep(sessionId, OPS, (view) => ({
        result: ok(true),
        change: {
          createProcessing: processingRecord(sessionId, view.now),
          insertJobs: [jobRecord(sessionId, { queuedAt: view.now, jobId: "job_short" as JobId })],
        },
      }));
      expect(bad.ok ? "OK" : bad.error.code).toBe("INTERNAL");
      expect(sleeps).toEqual([]);
      expect(value(await strict.store.remainingRecords(sessionId))).toBe(0);
    } finally {
      await strict.end();
    }
  });

  it("starts a rate window again in place, one row per session and route group", async () => {
    const sessionId = sessionIdOf();
    expect(value(await store.countRate(sessionId, "start", 200))).toBe(1);
    expect(value(await store.countRate(sessionId, "start", 200))).toBe(2);
    const first = await admin.query(
      "SELECT window_start FROM case_processing.processing_rate_count WHERE session_id = $1",
      [sessionId],
    );
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(value(await store.countRate(sessionId, "start", 200))).toBe(1);
    const rows = await admin.query(
      "SELECT window_start, count FROM case_processing.processing_rate_count WHERE session_id = $1",
      [sessionId],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].count).toBe(1);
    expect(new Date(rows.rows[0].window_start).getTime()).toBeGreaterThan(
      new Date(first.rows[0].window_start).getTime(),
    );
  });

  it("NFR14.5: 200 synthetic sessions stay under a few megabytes, and none remains once deleted", async () => {
    const sessions: SessionId[] = [];
    for (let i = 0; i < 200; i += 1) {
      const sessionId = sessionIdOf();
      sessions.push(sessionId);
      const job = await queue(store, sessionId, store.now());
      value(
        await store.sessionStep(sessionId, ENDS, () => ({
          result: ok(true),
          change: {
            updateJobs: [
              { jobId: job.jobId, patch: { state: "cancelled", finishedAt: store.now() } },
            ],
          },
        })),
      );
      value(await store.countRate(sessionId, "progress", 60_000));
    }
    const size = await admin.query(
      `SELECT sum(pg_total_relation_size(c.oid))::bigint AS bytes
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'case_processing' AND c.relkind = 'r'`,
    );
    expect(Number(size.rows[0].bytes)).toBeLessThan(5 * 1024 * 1024);
    for (const sessionId of sessions) value(await store.deleteSessionRecords(sessionId));
    const left = await admin.query(
      `SELECT (SELECT count(*) FROM case_processing.processing_job)
            + (SELECT count(*) FROM case_processing.session_processing)
            + (SELECT count(*) FROM case_processing.processing_rate_count) AS n`,
    );
    expect(Number(left.rows[0].n)).toBe(0);
  });

  it("NFR14.6: 50 sessions with 10 changes each at once need under 1% second tries, none exhausted", async () => {
    const sessions: { sessionId: SessionId; jobId: JobId }[] = [];
    for (let i = 0; i < 50; i += 1) {
      const sessionId = sessionIdOf();
      sessions.push({ sessionId, jobId: (await queue(store, sessionId, store.now())).jobId });
    }
    let decisions = 0;
    const results = await Promise.all(
      sessions.flatMap(({ sessionId, jobId }) =>
        Array.from({ length: 10 }, (_, n) =>
          store.sessionStep(sessionId, ENDS, (view) => {
            decisions += 1;
            const job = view.jobs.find((j) => j.jobId === jobId)!;
            return {
              result: ok(n),
              change: {
                processing: { idleMs: (view.processing?.idleMs ?? 0) + 1 },
                updateJobs: [{ jobId, patch: { failedPages: Math.min(60, job.failedPages + 1) } }],
              },
            };
          }),
        ),
      ),
    );
    expect(results.every((r) => r.ok && r.value.kind === "decided")).toBe(true);
    const secondTries = decisions - 500;
    expect(secondTries / 500).toBeLessThan(0.01);
    const rows = await admin.query(
      "SELECT min(revision)::int AS lo, max(revision)::int AS hi, min(idle_ms)::int AS idle FROM case_processing.session_processing",
    );
    expect(rows.rows[0]).toEqual({ lo: 10, hi: 10, idle: 10 });
  });
});
