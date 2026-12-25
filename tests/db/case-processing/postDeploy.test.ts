// case-processing code-generation Step 50: the post-deploy checks and the start-first deploy step
// against the throwaway store (cicd-pipeline section 6; R-18). The catalogue is read under
// cp_migrate, the heartbeat and run-lock rows under cp_operations, as on a real deploy. The
// throwaway server accepts plain connections, so the plain-connection check reports it, which is
// what it must do against a store that is not set up as specified. A database of its own; synthetic
// worker IDs and release tags only.
import type { Pool } from "pg";
import {
  checkGrants,
  checkPlainConnection,
  checkRoleSettings,
  checkScheduledJobs,
  readCatalogue,
  readRunRows,
  tryPlainConnection,
} from "@/scripts/case-processing/post-deploy-check";
import { readHeartbeatRows, startFirstDeploy } from "@/scripts/case-processing/start-first-deploy";
import { PgWorkerRows } from "@/units/case-processing/store/pg/heartbeat";
import { PgRunLock } from "@/units/case-processing/store/pg/runLock";
import { createCpTestDatabase, describeDb, type CpTestDatabase } from "./cpDbHarness";
import { createTestStore, type TestStore } from "./pgStoreHarness";

jest.setTimeout(120_000);

describeDb("case-processing post-deploy checks on the throwaway store", () => {
  let db: CpTestDatabase;
  let admin: Pool;
  let migrate: Pool;
  let operations: Pool;
  let built: TestStore;

  beforeAll(async () => {
    db = await createCpTestDatabase();
    admin = db.admin();
    migrate = await db.as("cp_migrate");
    operations = await db.as("cp_operations");
    built = await createTestStore(db);
  });
  afterAll(async () => {
    await built.end();
    await db.drop();
  });

  it("passes the role settings and the grants as the migrations set them, read under cp_migrate", async () => {
    const view = await readCatalogue(migrate);
    expect(checkRoleSettings(view)).toMatchObject({ status: "passed" });
    expect(checkGrants(view)).toMatchObject({ status: "passed" });
  });

  it("fails on a widened grant and a raised connection limit, then passes once repaired", async () => {
    await admin.query("GRANT INSERT ON case_processing.processing_job TO cp_job");
    await admin.query("ALTER ROLE cp_operations CONNECTION LIMIT 100");
    try {
      const view = await readCatalogue(migrate);
      expect(checkGrants(view)).toMatchObject({
        status: "failed",
        detail: "grants differ: cp_job tables processing_job",
      });
      expect(checkRoleSettings(view)).toMatchObject({
        status: "failed",
        detail: "settings differ for: cp_operations",
      });
    } finally {
      await admin.query("REVOKE INSERT ON case_processing.processing_job FROM cp_job");
      await admin.query("ALTER ROLE cp_operations CONNECTION LIMIT 24");
    }
    const repaired = await readCatalogue(migrate);
    expect(checkGrants(repaired).status).toBe("passed");
    expect(checkRoleSettings(repaired).status).toBe("passed");
  });

  it("reports the throwaway server's plain connection as accepted, and an unreachable store as such", async () => {
    const accepted = await tryPlainConnection(await db.urlFor("cp_operations"));
    expect(accepted).toBe("accepted");
    expect(checkPlainConnection(accepted).status).toBe("failed");
    const closed = new URL(await db.urlFor("cp_operations"));
    closed.port = "1";
    expect(await tryPlainConnection(closed.toString(), 1_000)).toBe("unreachable");
  });

  it("waits for the new worker's heartbeat row; the old worker's row never passes", async () => {
    const rows = new PgWorkerRows(built.job!);
    const deployStartedAt = Date.now();
    expect(
      (
        await rows.beat({
          workerId: "w-old",
          release: "r-old",
          startedAt: deployStartedAt - 3_600_000,
          registeredAt: deployStartedAt - 3_600_000,
        })
      ).ok,
    ).toBe(true);
    const signalOld = jest.fn(async () => undefined);
    const clock = {
      now: () => Date.now(),
      sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    };
    const tooSoon = await startFirstDeploy({
      release: "r-new",
      deployStartedAt,
      readRows: () => readHeartbeatRows(operations),
      signalOld,
      waitMs: 300,
      pollMs: 100,
      ...clock,
    });
    expect(tooSoon.ok).toBe(false);
    expect(signalOld).not.toHaveBeenCalled();
    const startedAt = Date.now();
    expect((await rows.beat({ workerId: "w-new", release: "r-new", startedAt })).ok).toBe(true);
    const unregistered = await startFirstDeploy({
      release: "r-new",
      deployStartedAt,
      readRows: () => readHeartbeatRows(operations),
      signalOld,
      waitMs: 300,
      pollMs: 100,
      ...clock,
    });
    expect(unregistered.ok).toBe(false);
    expect(
      (
        await rows.beat({
          workerId: "w-new",
          release: "r-new",
          startedAt,
          registeredAt: Date.now(),
        })
      ).ok,
    ).toBe(true);
    const ready = await startFirstDeploy({
      release: "r-new",
      deployStartedAt,
      readRows: () => readHeartbeatRows(operations),
      signalOld,
      ...clock,
    });
    expect(ready).toMatchObject({ ok: true, workerId: "w-new" });
    expect(signalOld).toHaveBeenCalledTimes(1);
  });

  it("reads every scheduled job's run row under cp_operations and checks the one-minute runs", async () => {
    const lock = new PgRunLock({ job: built.job!, leaseMs: 4_500, dueToleranceMs: 500 });
    expect((await lock.ensureRows(["session-idle-sweep", "rules-access-retention"])).ok).toBe(true);
    const newWorkerStartedAt = Date.now() - 1_000;
    const expected = [
      { name: "session-idle-sweep", intervalMs: 60_000 },
      { name: "rules-access-retention", intervalMs: 86_400_000 },
    ];
    expect(
      checkScheduledJobs(await readRunRows(operations), expected, newWorkerStartedAt),
    ).toMatchObject({
      status: "failed",
      detail: "not run since the new worker started: session-idle-sweep",
    });
    const token = await lock.take("session-idle-sweep", 60_000, "w-new");
    expect(token).toEqual(expect.any(Number));
    expect(
      checkScheduledJobs(await readRunRows(operations), expected, newWorkerStartedAt).status,
    ).toBe("passed");
    expect(
      checkScheduledJobs(
        await readRunRows(operations),
        [...expected, { name: "missing-job", intervalMs: 60_000 }],
        newWorkerStartedAt,
      ),
    ).toMatchObject({ status: "failed", detail: "no run row for: missing-job" });
  });
});
