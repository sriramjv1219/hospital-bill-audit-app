// case-processing code-generation Step 51: the recovery drill on the throwaway store (NFR3.10;
// cicd-pipeline stage 8). The schema is dropped with synthetic rows in it, rebuilt by the bootstrap
// and the migrations from empty, and a synthetic check runs through: a job queued under
// cp_operations, claimed under cp_job, cancelled and deleted. A database of its own.
import type { Pool } from "pg";
import { newId } from "@/contracts/server/ids/newId";
import type { SessionId } from "@/contracts/types/ids";
import { runRecoveryDrill, runSql, storeRoundTrip } from "@/scripts/case-processing/recovery-drill";
import { startJob } from "@/units/case-processing/operations/startJob";
import { createCpTestDatabase, describeDb, type CpTestDatabase } from "./cpDbHarness";
import { createTestStore, type TestStore } from "./pgStoreHarness";
import { defaultProcessingSettings } from "@/contracts/server/config/processingConfig";
import { systemClock } from "@/units/case-processing/boundary";

jest.setTimeout(120_000);

describeDb("the case-processing recovery drill", () => {
  let db: CpTestDatabase;
  let admin: Pool;
  beforeAll(async () => {
    db = await createCpTestDatabase();
    admin = db.admin();
  });
  afterAll(async () => {
    await db.drop();
  });

  it("replaces a lost store with an empty one well within 2 hours, and a new check runs", async () => {
    const before = await createTestStore(db);
    const context = {
      store: before.store,
      settings: defaultProcessingSettings("test"),
      clock: systemClock,
    };
    const started = await startJob(context, {
      sessionId: newId("SessionId") as SessionId,
      from: "bill-model",
    });
    expect(started.ok).toBe(true);
    await before.end();
    let after: TestStore | undefined;
    try {
      const report = await runRecoveryDrill({
        runAsAdmin: (sql) => runSql(db.url, sql),
        migrate: () => db.migrate(),
        syntheticCheck: async () => {
          after = await createTestStore(db);
          return storeRoundTrip(after.store);
        },
      });
      expect(report.steps.map((s) => [s.name, s.ok])).toEqual([
        ["drop", true],
        ["bootstrap", true],
        ["migrate", true],
        ["synthetic check", true],
      ]);
      expect(report.ok).toBe(true);
      expect(report.durationMs).toBeLessThan(60_000);
    } finally {
      await after?.end();
    }
    const jobs = await admin.query("SELECT count(*)::int AS n FROM case_processing.processing_job");
    expect(jobs.rows[0].n).toBe(0);
    const migrations = await admin.query(
      "SELECT count(*)::int AS n FROM case_processing.cp_schema_migrations",
    );
    expect(migrations.rows[0].n).toBeGreaterThan(0);
  });

  it("fails the drill when the schema cannot be dropped", async () => {
    const report = await runRecoveryDrill({
      runAsAdmin: (sql) => runSql(db.url.replace(/\/[^/]+$/, "/hbc_no_such_database"), sql),
      migrate: () => db.migrate(),
      syntheticCheck: async () => ({ ok: true, detail: "not reached" }),
    });
    expect(report.ok).toBe(false);
    expect(report.steps).toHaveLength(1);
    expect(report.steps[0]).toMatchObject({ name: "drop", ok: false });
  });
});
