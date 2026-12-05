// Step 21 (database job, Bolt 13): migration 0004. Promotions are insert-only for every role and
// seeded with no row; an anonymised account holds only the placeholder, is never active and never
// changes again; a display name changes only on anonymising; the access-log marker sits only on an
// account-deactivated entry (BR4.7; NFR4.1, NFR7.5, NFR8.3). Synthetic data only.
import { Pool } from "pg";
import { createTestDatabase, describeDb, type TestDatabase } from "./dbHarness";

const STAFF = "stf_SyntheticOpsAccount001";
const OTHER = "stf_SyntheticOpsAccount002";
const SESSION = "sts_SyntheticSession000001";
const CHANGE = "chg_SyntheticChange0000001";
const PROMOTION = "prm_SyntheticPromotion0001";

describeDb("migration 0004: promotions, anonymised accounts, log marker (real PostgreSQL)", () => {
  let db: TestDatabase;
  let pool: Pool;
  beforeAll(async () => {
    db = await createTestDatabase();
    pool = db.pool();
  });
  afterAll(async () => {
    await db.drop();
  });

  /** Runs `sql` as `role` in its own transaction and rolls back; resolves to the error code or "ok". */
  async function as(role: string, sql: string, params: unknown[] = []): Promise<string> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (role !== "postgres") await client.query(`SET LOCAL ROLE ${role}`);
      await client.query(sql, params);
      await client.query("COMMIT");
      return "ok";
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      return (error as { code?: string }).code ?? "error";
    } finally {
      client.release();
    }
  }

  /** Writes one approved promotion change and its version, as the publish would. */
  async function publishedChange(): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO rule_changes (change_id, kind, status, edits, why, source, proposed_by, proposed_at,
           approved_by, approved_at, library_version, self_approved, self_approval_reason)
         VALUES ($1, 'promotion', 'approved', '[]'::jsonb, 'w', 's', $2, now(), $2, now(), 1, true, 'r')`,
        [CHANGE, STAFF],
      );
      await client.query(
        `INSERT INTO library_versions (number, published_at, change_id, chain_hash)
         VALUES (1, now(), $1, repeat('a', 64))`,
        [CHANGE],
      );
      await client.query("COMMIT");
    } finally {
      client.release();
    }
  }

  const insertPromotion = (id = PROMOTION, steppedUp = "now() - interval '1 minute'") =>
    `INSERT INTO check_promotions (promotion_id, check_id, change_id, library_version, staff_id,
       staff_session_id, stepped_up_at, promoted_at)
     VALUES ('${id}', 'chk_duplicate-line', '${CHANGE}', 1, '${STAFF}', '${SESSION}', ${steppedUp}, now())`;

  it("applies from empty with the earlier migrations and seeds no promotion", async () => {
    const applied = await pool.query("SELECT name FROM schema_migrations ORDER BY id");
    expect(applied.rows.map((r) => r.name)).toContain("0004_changes.sql");
    const count = await pool.query("SELECT count(*)::int AS n FROM check_promotions");
    expect(count.rows[0].n).toBe(0);
    const owner = await pool.query(
      "SELECT tableowner FROM pg_tables WHERE tablename = 'check_promotions'",
    );
    expect(owner.rows[0].tableowner).toBe("hbc_migration_owner");
  });

  it("gives promotions insert and select to the app, select to the worker and set-up, and UPDATE or DELETE to nobody", async () => {
    for (const role of ["hbc_app", "hbc_worker", "hbc_setup", "hbc_retention"]) {
      const p = await pool.query(
        `SELECT has_table_privilege($1, 'check_promotions', 'INSERT') AS i,
                has_table_privilege($1, 'check_promotions', 'SELECT') AS s,
                has_table_privilege($1, 'check_promotions', 'UPDATE') AS u,
                has_table_privilege($1, 'check_promotions', 'DELETE') AS d`,
        [role],
      );
      expect(p.rows[0]).toEqual({
        i: role === "hbc_app",
        s: role !== "hbc_retention",
        u: false,
        d: false,
      });
    }
  });

  it("keeps a promotion for good, even for the owner and the superuser, and uses a record once (BR4.7)", async () => {
    await publishedChange();
    expect(await as("hbc_app", insertPromotion())).toBe("ok");
    expect(await as("hbc_app", insertPromotion("prm_SyntheticPromotion0002"))).toBe("23505");
    expect(await as("postgres", "UPDATE check_promotions SET promoted_at = now()")).toBe("P0001");
    expect(await as("postgres", "DELETE FROM check_promotions")).toBe("P0001");
    expect(await as("postgres", "TRUNCATE check_promotions")).toBe("P0001");
    expect(await as("hbc_migration_owner", "DELETE FROM check_promotions")).toBe("P0001");
  });

  it("refuses a promotion whose step-up is after the promotion, or that names no session", async () => {
    expect(
      await as(
        "hbc_app",
        insertPromotion("prm_SyntheticPromotion0003", "now() + interval '1 minute'"),
      ),
    ).toBe("23514");
    expect(
      await as(
        "hbc_app",
        `INSERT INTO check_promotions (promotion_id, check_id, change_id, library_version, staff_id,
           stepped_up_at, promoted_at)
         VALUES ('prm_SyntheticPromotion0004', 'chk_x', '${CHANGE}', 1, '${STAFF}', now(), now())`,
      ),
    ).toBe("23502");
  });

  it("holds an anonymised account to the placeholder, never active, never changed again (NFR8.3)", async () => {
    await pool.query(
      `INSERT INTO staff_accounts (staff_id, display_name, roles, issuer, subject, active, created_at)
       VALUES ($1, 'Synthetic Ops Person', ARRAY['ops'], 'https://fake-provider.test', 'synthetic-sub-1', true, now()),
              ($2, 'Synthetic Other Person', ARRAY['ops'], 'https://fake-provider.test', 'synthetic-sub-2', true, now())`,
      [STAFF, OTHER],
    );
    expect(
      await as(
        "hbc_app",
        `UPDATE staff_accounts SET display_name = 'Renamed' WHERE staff_id = '${STAFF}'`,
      ),
    ).toBe("P0001");
    expect(
      await as(
        "hbc_app",
        `UPDATE staff_accounts SET anonymised_at = now(), anonymised_by = '${OTHER}',
           display_name = 'former-${STAFF}', subject = 'former-${STAFF}' WHERE staff_id = '${STAFF}'`,
      ),
    ).toBe("23514");
    expect(
      await as(
        "hbc_app",
        `UPDATE staff_accounts SET active = false, deactivated_at = now(), anonymised_at = now(),
           display_name = 'former-${STAFF}', subject = 'former-${STAFF}' WHERE staff_id = '${STAFF}'`,
      ),
    ).toBe("23514");
    expect(
      await as(
        "hbc_app",
        `UPDATE staff_accounts SET active = false, deactivated_at = now(), anonymised_at = now(),
           anonymised_by = '${OTHER}', display_name = 'Kept Name', subject = 'former-${STAFF}'
         WHERE staff_id = '${STAFF}'`,
      ),
    ).toBe("23514");
    expect(
      await as(
        "hbc_app",
        `UPDATE staff_accounts SET active = false, deactivated_at = now(), anonymised_at = now(),
           anonymised_by = '${OTHER}', display_name = 'former-${STAFF}', subject = 'former-${STAFF}'
         WHERE staff_id = '${STAFF}'`,
      ),
    ).toBe("ok");
    expect(
      await as(
        "hbc_app",
        `UPDATE staff_accounts SET active = true, deactivated_at = NULL WHERE staff_id = '${STAFF}'`,
      ),
    ).toBe("P0001");
    expect(
      await as(
        "postgres",
        `UPDATE staff_accounts SET roles = ARRAY['support'] WHERE staff_id = '${STAFF}'`,
      ),
    ).toBe("P0001");
  });

  it("puts the anonymised marker only on an account-deactivated entry", async () => {
    const entry = (id: string, action: string, marker: string | null) =>
      as(
        "hbc_app",
        `INSERT INTO access_log (access_log_id, staff_id, at, action, target_type, target_id, outcome, channel, marker)
         VALUES ($1, $2, now(), $3, 'staff-account', $4, 'allowed', 'web', $5)`,
        [id, OTHER, action, STAFF, marker],
      );
    expect(await entry("alg_SyntheticEntry00000001", "account-deactivated", "anonymised")).toBe(
      "ok",
    );
    expect(await entry("alg_SyntheticEntry00000002", "account-deactivated", null)).toBe("ok");
    expect(await entry("alg_SyntheticEntry00000003", "roles-changed", "anonymised")).toBe("23514");
    expect(await entry("alg_SyntheticEntry00000004", "account-deactivated", "erased")).toBe(
      "23514",
    );
  });
});
