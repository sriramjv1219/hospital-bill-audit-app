// Step 42 (database job, test-set-quality Bolt 26): migration 0005 widens the access-log lists to
// the values test-set-quality writes (CN-TQ5; change note CN-42). It applies with the earlier files,
// the new action and target types insert, every earlier value still inserts, and a value on no list
// is refused. Synthetic data only.
import { Pool } from "pg";
import {
  ACCESS_LOG_ACTIONS,
  ACCESS_LOG_TARGET_TYPES,
} from "@/contracts/server/vocabulary/accessLog";
import { createTestDatabase, describeDb, type TestDatabase } from "./dbHarness";

const STAFF = "stf_SyntheticOpsAccount001";

describeDb("migration 0005: the test-set access-log lists (real PostgreSQL)", () => {
  let db: TestDatabase;
  let pool: Pool;
  beforeAll(async () => {
    db = await createTestDatabase();
    pool = db.pool();
  });
  afterAll(async () => {
    await db.drop();
  });

  let n = 0;
  /** Inserts one entry as the app role and rolls back; resolves to the error code or "ok". */
  async function entry(action: string, targetType: string): Promise<string> {
    n += 1;
    const id = `alg_SyntheticEntry${String(n).padStart(8, "0")}`;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE hbc_app");
      await client.query(
        `INSERT INTO access_log (access_log_id, staff_id, at, action, target_type, target_id, outcome, channel)
         VALUES ($1, $2, now(), $3, $4, 'exp_SyntheticExport0000001', 'allowed', 'web')`,
        [id, STAFF, action, targetType],
      );
      await client.query("ROLLBACK");
      return "ok";
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      return (error as { code?: string }).code ?? "error";
    } finally {
      client.release();
    }
  }

  it("applies from empty after 0004", async () => {
    const applied = await pool.query("SELECT name FROM schema_migrations ORDER BY id");
    const names = applied.rows.map((r) => r.name as string);
    expect(names).toContain("0005_test_set_access.sql");
    expect(names.indexOf("0005_test_set_access.sql")).toBe(names.indexOf("0004_changes.sql") + 1);
  });

  it("accepts the action download and the target types export, promotion, consent and residency-decision", async () => {
    expect(await entry("download", "export")).toBe("ok");
    for (const target of ["export", "promotion", "consent", "residency-decision"])
      expect(await entry("read", target)).toBe("ok");
  });

  it("accepts every value of the contracts lists, so the database and the vocabulary agree", async () => {
    for (const action of ACCESS_LOG_ACTIONS)
      expect([action, await entry(action, "other")]).toEqual([action, "ok"]);
    for (const target of ACCESS_LOG_TARGET_TYPES)
      expect([target, await entry("read", target)]).toEqual([target, "ok"]);
  });

  it("refuses an action or a target type on no list", async () => {
    expect(await entry("upload", "export")).toBe("23514");
    expect(await entry("read", "bill-content")).toBe("23514");
  });
});
