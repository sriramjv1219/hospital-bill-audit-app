// Steps 35 and 41: the scheduled-job run lock and the heartbeat rows on PostgreSQL at the 1/10 time
// scale (TS-4; NFR3.11, NFR18.3; reliability-design section 6; reviews R-06, R-07, R-18;
// observability-design section 3). First the statements of store/pg/runLock.ts and
// store/pg/heartbeat.ts in this process on the cp_job pool, with JobRunner on top; then the run lock
// across worker processes, with the holder killed. A database of its own; the scheduled jobs are
// synthetic and do nothing.
import type { Pool } from "pg";
import { ok } from "@/contracts/server/errors/result";
import { JobRunner } from "@/contracts/server/jobs/scheduledJobs";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import type { ProcessingPool } from "@/units/case-processing/store/pg/pool";
import { PgWorkerRows } from "@/units/case-processing/store/pg/heartbeat";
import { PgRunLock } from "@/units/case-processing/store/pg/runLock";
import { captureLogs } from "../../unit/case-processing/worker/workerHarness";
import { createCpTestDatabase, describeDb, type CpTestDatabase } from "./cpDbHarness";
import {
  createProcessHarness,
  harnessSettings,
  TIME_SCALE,
  waitFor,
  type ProcessHarness,
} from "./processHarness";
import { createTestStore, emptyTables, type TestStore } from "./pgStoreHarness";

jest.setTimeout(180_000);

const settings = harnessSettings();
const LEASE = settings.durations.runLockLease;
const TOLERANCE = settings.durations.dueTolerance;
const TICK = settings.durations.schedulerTick;
/** The one-minute and hourly intervals at the 1/10 scale. */
const MINUTE = 60_000 * TIME_SCALE;
const HOUR = 3_600_000 * TIME_SCALE;
/** NFR3.11: a run lost with its holder happens again on another worker within 2 minutes. */
const TAKEN_AGAIN_MS = 120_000 * TIME_SCALE;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describeDb("the PostgreSQL run lock and heartbeat rows", () => {
  let db: CpTestDatabase;
  let built: TestStore;
  let job: ProcessingPool;
  let lock: PgRunLock;
  let admin: Pool;

  beforeAll(async () => {
    db = await createCpTestDatabase();
    admin = db.admin();
    built = await createTestStore(db);
    job = built.job!;
    lock = new PgRunLock({ job, leaseMs: LEASE, dueToleranceMs: TOLERANCE });
  });
  beforeEach(async () => {
    await emptyTables(db);
  });
  afterAll(async () => {
    await built.end();
    await db.drop();
  });

  const row = async (name: string) =>
    (
      await admin.query(
        "SELECT holder, lock_token, lock_expires_at, last_started_at, last_finished_at FROM case_processing.scheduled_job_run WHERE name = $1",
        [name],
      )
    ).rows[0];

  describe("the run lock statements", () => {
    it("registration inserts each missing row once and refuses a name out of form", async () => {
      expect(await lock.ensureRows(["cp-a", "cp-b"])).toEqual(ok(undefined));
      await lock.take("cp-a", MINUTE, "w-one");
      expect(await lock.ensureRows(["cp-a", "cp-b", "cp-c"])).toEqual(ok(undefined));
      const { rows } = await admin.query(
        "SELECT name, holder FROM case_processing.scheduled_job_run ORDER BY name",
      );
      expect(rows).toEqual([
        { name: "cp-a", holder: "w-one" },
        { name: "cp-b", holder: null },
        { name: "cp-c", holder: null },
      ]);
      const refused = await lock.ensureRows(["Not A Name"]);
      expect(refused.ok).toBe(false);
    });

    it("takes a free, due lock once; a second taker gets nothing while it is held", async () => {
      await lock.ensureRows(["cp-a"]);
      expect(await lock.lastStartedAt("cp-a")).toBeNull();
      const token = await lock.take("cp-a", MINUTE, "w-one");
      expect(token).toEqual(expect.any(Number));
      expect(await lock.take("cp-a", 0, "w-two")).toBeNull();
      expect(await lock.take("cp-a", MINUTE, "w-one")).toBeNull();
      expect((await row("cp-a")).holder).toBe("w-one");
      expect(await lock.lastStartedAt("cp-a")).toBeInstanceOf(Date);
    });

    it("renews only with the current token; finish clears the holder and sets last_finished_at", async () => {
      await lock.ensureRows(["cp-a"]);
      const token = (await lock.take("cp-a", MINUTE, "w-one"))!;
      expect(await lock.renew("cp-a", token)).toBe(true);
      expect(await lock.renew("cp-a", token - 1)).toBe(false);
      await lock.finish("cp-a", token - 1);
      expect((await row("cp-a")).holder).toBe("w-one");
      await lock.finish("cp-a", token);
      const after = await row("cp-a");
      expect(after.holder).toBeNull();
      expect(after.lock_expires_at).toBeNull();
      expect(after.last_finished_at).not.toBeNull();
      expect(await lock.renew("cp-a", token)).toBe(false);
    });

    it("a finished job is due again its interval less the 5 s tolerance (scaled) after its start", async () => {
      await lock.ensureRows(["cp-a"]);
      const interval = 2_000;
      await lock.finish("cp-a", (await lock.take("cp-a", interval, "w-one"))!);
      expect(await lock.take("cp-a", interval, "w-two")).toBeNull();
      await sleep(interval - TOLERANCE - 300);
      expect(await lock.take("cp-a", interval, "w-two")).toBeNull();
      await sleep(400);
      expect(await lock.take("cp-a", interval, "w-two")).toEqual(expect.any(Number));
    });

    it("R-06: a lost run (started, never finished, lease run out) is taken at once whatever the interval", async () => {
      await lock.ensureRows(["cp-hourly"]);
      const lost = (await lock.take("cp-hourly", HOUR, "w-gone"))!;
      expect(await lock.take("cp-hourly", HOUR, "w-two")).toBeNull();
      await sleep(LEASE + 200);
      const token = await lock.take("cp-hourly", HOUR, "w-two");
      expect(token).toBeGreaterThan(lost);
      expect(await lock.renew("cp-hourly", lost)).toBe(false);
      await lock.finish("cp-hourly", lost);
      expect((await row("cp-hourly")).holder).toBe("w-two");
    });
  });

  describe("JobRunner on the lock", () => {
    function counting(name: string, runMs = 100) {
      const starts: number[] = [];
      let running = 0;
      let overlap = false;
      const job: ScheduledJob = {
        name,
        schedule: "every minute",
        intervalSeconds: 60,
        run: async () => {
          starts.push(Date.now());
          running += 1;
          if (running > 1) overlap = true;
          await sleep(runMs);
          running -= 1;
          return ok({ processed: 0 });
        },
      };
      return { job, starts, overlapped: () => overlap };
    }

    function runnerOf(holder: string, job: ScheduledJob) {
      const runner = new JobRunner({ lock, holder, timeScale: TIME_SCALE });
      expect(runner.register(job).ok).toBe(true);
      return runner;
    }

    it("two workers: the job runs once per interval and never on both", async () => {
      await lock.ensureRows(["cp-minute"]);
      const shared = counting("cp-minute", 300);
      const one = runnerOf("w-one", shared.job);
      const two = runnerOf("w-two", shared.job);
      const until = Date.now() + 2 * MINUTE + 1_000;
      while (Date.now() < until) {
        await Promise.all([one.runDue(), two.runDue()]);
        await sleep(250);
      }
      expect(shared.starts).toHaveLength(3);
      expect(shared.overlapped()).toBe(false);
      const gaps = shared.starts.slice(1).map((at, i) => at - shared.starts[i]!);
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(MINUTE - TOLERANCE);
    });

    it("ticks jittered by up to 3 s (scaled) on one worker: the one-minute job still runs every tick", async () => {
      await lock.ensureRows(["cp-minute"]);
      const counted = counting("cp-minute");
      const runner = runnerOf("w-one", counted.job);
      const ticks = 4;
      const start = Date.now();
      for (let tick = 0; tick < ticks; tick += 1) {
        const jitter = tick === 0 ? 0 : Math.round(Math.random() * settings.durations.testJitter);
        const at = start + tick * TICK + jitter;
        await sleep(Math.max(0, at - Date.now()));
        await runner.runDue();
      }
      expect(counted.starts).toHaveLength(ticks);
    });

    it("R-18: the missed-run check reads the last start from the store, so it holds across a restart", async () => {
      const logs = captureLogs();
      try {
        await lock.ensureRows(["cp-minute"]);
        const before = runnerOf("w-old", counting("cp-minute").job);
        await before.runDue();
        expect(logs.events("alert.scheduled-job-missed")).toHaveLength(0);
        // The worker is gone for more than two intervals; a fresh runner (the restart) sees it.
        await admin.query(
          "UPDATE case_processing.scheduled_job_run SET last_started_at = now() - make_interval(secs => $1), last_finished_at = now() - make_interval(secs => $1) WHERE name = 'cp-minute'",
          [(2 * MINUTE + 1_000) / 1000],
        );
        const restarted = runnerOf("w-new", counting("cp-minute").job);
        await restarted.runDue();
        expect(logs.events("alert.scheduled-job-missed")).toHaveLength(1);
        await restarted.runDue();
        expect(logs.events("alert.scheduled-job-missed")).toHaveLength(1);
      } finally {
        logs.stop();
      }
    });
  });

  describe("the heartbeat rows", () => {
    it("upserts the beat, keeps the first registered_at, counts live rows and deletes its own and stale ones", async () => {
      const rows = new PgWorkerRows(job);
      const startedAt = Date.now();
      expect((await rows.beat({ workerId: "w-one", release: "v1.2.3", startedAt })).ok).toBe(true);
      expect(
        (
          await rows.beat({
            workerId: "w-one",
            release: "v1.2.3",
            startedAt,
            registeredAt: startedAt,
          })
        ).ok,
      ).toBe(true);
      await rows.beat({
        workerId: "w-one",
        release: "v1.2.3",
        startedAt,
        registeredAt: startedAt + 5_000,
      });
      await rows.beat({ workerId: "w-two", release: "v1.2.4", startedAt });
      const { rows: stored } = await admin.query(
        "SELECT worker_id, release, extract(epoch FROM registered_at) * 1000 AS registered FROM case_processing.worker_heartbeat ORDER BY worker_id",
      );
      expect(stored.map((r) => r.worker_id)).toEqual(["w-one", "w-two"]);
      expect(Math.abs(Number(stored[0].registered) - startedAt)).toBeLessThan(5);
      expect(stored[1].registered).toBeNull();
      expect(await rows.liveWorkers(settings.durations.liveWindow)).toEqual(ok(2));
      await admin.query(
        "UPDATE case_processing.worker_heartbeat SET beat_at = now() - interval '2 days' WHERE worker_id = 'w-two'",
      );
      expect(await rows.liveWorkers(settings.durations.liveWindow)).toEqual(ok(1));
      expect(await rows.removeStaleWorkers(24 * 60 * 60 * 1000)).toEqual(ok(1));
      expect(await rows.removeWorker("w-one")).toEqual(ok(undefined));
      expect(await rows.liveWorkers(settings.durations.liveWindow)).toEqual(ok(0));
    });
  });
});

describeDb("the run lock across worker processes (NFR3.11)", () => {
  let db: CpTestDatabase;
  let h: ProcessHarness;
  const JOBS = [
    { name: "cp-test-minute", intervalSeconds: 60 },
    { name: "cp-test-hourly", intervalSeconds: 3_600 },
  ];

  beforeAll(async () => {
    db = await createCpTestDatabase();
    h = await createProcessHarness(db);
  });
  afterEach(async () => {
    await h.killAll();
    h.world.reset();
    await emptyTables(db);
  });
  afterAll(async () => {
    await h.close();
    await db.drop();
  });

  const runsOf = (name: string) =>
    h.world.callsOf("scheduled").filter((c) => c.input.name === name);

  it("two workers: each job once per interval, never on both", async () => {
    h.world.script.delayMs = { scheduled: 500 };
    await h.startWorker("a", { scheduled: JOBS });
    await h.startWorker("b", { scheduled: JOBS });
    await sleep(2 * MINUTE + 1_500);
    const minute = runsOf("cp-test-minute");
    expect(minute.length).toBeGreaterThanOrEqual(2);
    expect(minute.length).toBeLessThanOrEqual(3);
    for (let i = 1; i < minute.length; i += 1) {
      expect(minute[i]!.at - minute[i - 1]!.at).toBeGreaterThanOrEqual(MINUTE - TOLERANCE);
      expect(minute[i]!.at).toBeGreaterThanOrEqual(minute[i - 1]!.endedAt!);
    }
    expect(runsOf("cp-test-hourly")).toHaveLength(1);
  });

  it.each([["cp-test-minute"], ["cp-test-hourly"]])(
    "the holder killed during a run of %s: a new run on the other worker within 2 minutes",
    async (name) => {
      const pause = h.world.pause("scheduled", (c) => c.input.name === name);
      await h.startWorker("a", { scheduled: JOBS });
      const held = await pause.reached;
      await h.startWorker("b", { scheduled: JOBS });
      await h.worker(held.worker).kill();
      const killedAt = Date.now();
      pause.release();
      await waitFor(
        "a run on the other worker",
        () => runsOf(name).some((c) => c.worker === "b" && c.at > killedAt),
        TAKEN_AGAIN_MS + 2_000,
      );
      const again = runsOf(name).find((c) => c.worker === "b" && c.at > killedAt)!;
      expect(again.at - killedAt).toBeLessThanOrEqual(TAKEN_AGAIN_MS);
    },
  );
});
