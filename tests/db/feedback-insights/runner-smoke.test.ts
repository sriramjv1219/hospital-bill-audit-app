// Runner readiness for the feedback-insights database tests (plan Step 2; Infra R-03): the throwaway
// PostgreSQL of `npm run test:db:up` is reachable, a database of its own can be made and dropped,
// and the files run one after another (`maxWorkers: 1` in jest.db.config.ts). Synthetic data only.
import { Pool } from "pg";
import { adminUrl, describeDb } from "../rules-access/dbHarness";

describeDb("feedback-insights database runner", () => {
  it("reaches the throwaway server, which runs PostgreSQL 15 or later", async () => {
    const pool = new Pool({ connectionString: adminUrl(), max: 1 });
    try {
      const version = await pool.query("SHOW server_version_num");
      expect(Number(version.rows[0].server_version_num)).toBeGreaterThanOrEqual(150000);
    } finally {
      await pool.end();
    }
  });

  it("makes and drops a database of its own", async () => {
    const name = `hbc_fi_smoke_${process.pid}_${Date.now().toString(36)}`;
    const admin = new Pool({ connectionString: adminUrl(), max: 1 });
    try {
      await admin.query(`CREATE DATABASE ${name}`);
      const found = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
      expect(found.rowCount).toBe(1);
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    }
  });
});
