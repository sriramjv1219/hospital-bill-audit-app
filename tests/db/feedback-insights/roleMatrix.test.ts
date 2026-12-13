// Plan Step 8: each role executes only its own functions and touches no table directly
// (security-design section 2; NFR7.2; R-10, R-17; Infra R-01, R-16).
import type { Pool } from "pg";
import {
  createRecordTestDatabase,
  describeDb,
  RECORD_LOGINS,
  type RecordLogin,
  type RecordTestDatabase,
} from "./recordDbHarness";

jest.setTimeout(300_000);

const NOW = "now()";
const CALLS: Record<string, string> = {
  store_record:
    "SELECT record_store.store_record('AAAAAAAAAAAAAAAAAAAAAA', now(), '{}'::jsonb, '[]'::jsonb)",
  increment_insurance_total: "SELECT record_store.increment_insurance_total()",
  grouped_counts: `SELECT * FROM record_store.grouped_counts(${NOW})`,
  insurance_total: "SELECT record_store.insurance_total()",
  delete_due_records: `SELECT record_store.delete_due_records(${NOW}, 1)`,
  count_due_records: `SELECT record_store.count_due_records(${NOW}, interval '0')`,
  record_store_size: "SELECT * FROM record_store.record_store_size()",
  record_store_upkeep: "SELECT * FROM record_store.record_store_upkeep()",
  record_clock_offset: "SELECT record_store.record_clock_offset()",
  record_deletion_run: `SELECT record_store.record_deletion_run(${NOW}, 0, 'succeeded')`,
  delete_old_runs: `SELECT record_store.delete_old_runs(${NOW})`,
  set_insurance_total: "SELECT record_store.set_insurance_total(0)",
  store_clock: "SELECT record_store.store_clock()",
  check_now: `SELECT record_store.check_now(${NOW})`,
};

const ALLOWED: Record<Exclude<RecordLogin, "hbc_rec_migrator">, string[]> = {
  hbc_rec_writer: ["store_record", "increment_insurance_total"],
  hbc_rec_reader: ["grouped_counts"],
  hbc_rec_total: ["insurance_total"],
  hbc_rec_deletion: [
    "delete_due_records",
    "count_due_records",
    "record_store_size",
    "record_store_upkeep",
    "record_clock_offset",
    "record_deletion_run",
    "delete_old_runs",
  ],
};

/** Each table with one real column, so an update is refused for lack of rights, not for a typo. */
const TABLES: Record<string, string> = {
  records: "delete_by = now()",
  record_groups: "rating = NULL",
  insurance_total: "count = 9",
  deletion_runs: "status = 'failed'",
  record_clock: "offset_seconds = 1",
};

describeDb("record-store role matrix", () => {
  let db: RecordTestDatabase;
  beforeAll(async () => {
    db = await createRecordTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });

  async function tryCall(pool: Pool, sql: string): Promise<"allowed" | "denied" | "other"> {
    try {
      await pool.query(sql);
      return "allowed";
    } catch (error) {
      return (error as { code?: string }).code === "42501" ? "denied" : "other";
    }
  }

  it("lets each role execute only its own functions", async () => {
    for (const [login, allowed] of Object.entries(ALLOWED) as [keyof typeof ALLOWED, string[]][]) {
      const pool = await db.as(login);
      for (const [fn, sql] of Object.entries(CALLS)) {
        const outcome = await tryCall(pool, sql);
        // An allowed call may still be refused by its own checks (an empty record): never by rights.
        if (allowed.includes(fn)) expect([login, fn, outcome]).not.toEqual([login, fn, "denied"]);
        else expect([login, fn, outcome]).toEqual([login, fn, "denied"]);
      }
    }
  });

  it("refuses every direct select, insert, update and delete on every table to every role", async () => {
    for (const login of RECORD_LOGINS) {
      const pool = await db.as(login);
      for (const [table, assignment] of Object.entries(TABLES)) {
        for (const sql of [
          `SELECT * FROM record_store.${table}`,
          `INSERT INTO record_store.${table} DEFAULT VALUES`,
          `UPDATE record_store.${table} SET ${assignment}`,
          `DELETE FROM record_store.${table}`,
        ]) {
          expect([login, sql, await tryCall(pool, sql)]).toEqual([login, sql, "denied"]);
        }
      }
    }
  });

  it("lets only the owner seed the total and move the clock (through the migrator's SET ROLE)", async () => {
    const migrator = await db.as("hbc_rec_migrator");
    const client = await migrator.connect();
    try {
      await client.query("SET ROLE hbc_rec_owner");
      await client.query("SELECT record_store.set_insurance_total(7)");
      await client.query("UPDATE record_store.record_clock SET offset_seconds = 0");
      expect((await client.query("SELECT count FROM record_store.insurance_total")).rows).toEqual([
        { count: "7" },
      ]);
    } finally {
      await client.query("RESET ROLE").catch(() => undefined);
      client.release();
    }
  });

  it("gives PUBLIC no function and returns no record from any role-callable function (R-17)", async () => {
    const admin = db.admin();
    const publicExec = await admin.query(`
      SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'record_store' AND has_function_privilege('public', p.oid, 'EXECUTE')`);
    expect(publicExec.rows).toEqual([]);
    const returns = await admin.query(`
      SELECT p.proname, pg_get_function_result(p.oid) AS result
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'record_store'`);
    expect(returns.rows.length).toBeGreaterThanOrEqual(14);
    for (const { proname, result } of returns.rows as { proname: string; result: string }[]) {
      expect([proname, result]).not.toEqual([
        proname,
        expect.stringMatching(/record_id|\bbody\b|SETOF record_store\./),
      ]);
    }
  });

  it("answers the clock offset to the deletion role only (Infra R-01)", async () => {
    const deletion = await db.as("hbc_rec_deletion");
    expect((await deletion.query("SELECT record_store.record_clock_offset() AS o")).rows).toEqual([
      { o: 0 },
    ]);
    for (const login of ["hbc_rec_writer", "hbc_rec_reader", "hbc_rec_total"] as const) {
      const pool = await db.as(login);
      expect(await tryCall(pool, "SELECT record_store.record_clock_offset()")).toBe("denied");
    }
  });

  it("refuses a second connection to the total reader (connection limit 1)", async () => {
    const total = await db.as("hbc_rec_total", 2);
    const first = await total.connect();
    try {
      await expect(total.connect()).rejects.toThrow(/too many connections/);
    } finally {
      first.release();
    }
  });
});
