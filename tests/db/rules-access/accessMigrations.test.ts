// Step 14 (database job, Bolt 12): the access tables of 0003. The log is append-only for every role
// but retention's one delete of rows older than 180 days; an ended session is never reopened; an
// account is never deleted; the retention function is owned by a role that cannot log in; nothing is
// seeded; and every role holds only its rights (BR9.2, BR9.6, BR11.4; NFR7.8; security-design 8).
// Synthetic data only.
import { Pool } from "pg";
import { createTestDatabase, describeDb, type TestDatabase } from "./dbHarness";

const STAFF = "stf_SyntheticOpsAccount001";
const SESSION = "sts_SyntheticSession000001";
const ACCESS_TABLES = [
  "staff_accounts",
  "staff_sessions",
  "access_log",
  "access_log_outbox",
  "login_states",
  "rate_counters",
];

describeDb("access tables and permissions (real PostgreSQL)", () => {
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
      await client.query("ROLLBACK");
      return "ok";
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      return (error as { code?: string }).code ?? "error";
    } finally {
      client.release();
    }
  }

  const logRow = (id: string, at: string) =>
    pool.query(
      `INSERT INTO access_log (access_log_id, staff_id, at, action, target_type, target_id, outcome, channel)
       VALUES ($1, $2, $3, 'read', 'test-bill', 'tbl_SyntheticTestBill00001', 'allowed', 'web')`,
      [id, STAFF, at],
    );

  it("seeds no account, session, log, outbox, login-state or counter row", async () => {
    for (const table of ACCESS_TABLES) {
      const count = await pool.query(`SELECT count(*)::int AS n FROM ${table}`);
      expect(count.rows[0].n).toBe(0);
    }
  });

  it("the migration owner owns the tables; the retention function belongs to the retention role, which cannot log in or create", async () => {
    const owners = await pool.query(
      "SELECT tablename, tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY($1)",
      [ACCESS_TABLES],
    );
    expect(owners.rows).toHaveLength(ACCESS_TABLES.length);
    expect(owners.rows.every((r) => r.tableowner === "hbc_migration_owner")).toBe(true);
    const fn = await pool.query(
      "SELECT pg_get_userbyid(proowner) AS owner, prosecdef FROM pg_proc WHERE proname = 'access_log_retention'",
    );
    expect(fn.rows[0]).toEqual({ owner: "hbc_retention", prosecdef: true });
    const role = await pool.query(
      "SELECT rolcanlogin, has_schema_privilege('hbc_retention', 'public', 'CREATE') AS can_create, pg_has_role('hbc_migration_owner', 'hbc_retention', 'MEMBER') AS lent FROM pg_roles WHERE rolname = 'hbc_retention'",
    );
    expect(role.rows[0]).toEqual({ rolcanlogin: false, can_create: false, lent: false });
  });

  it("only the worker may run the retention function", async () => {
    expect(await as("hbc_worker", "SELECT * FROM access_log_retention()")).toBe("ok");
    for (const role of ["hbc_app", "hbc_setup"]) {
      expect(await as(role, "SELECT * FROM access_log_retention()")).toBe("42501");
    }
  });

  it("gives DELETE on the log to the retention role only, and UPDATE to nobody (BR11.4)", async () => {
    for (const role of ["hbc_app", "hbc_worker", "hbc_setup", "hbc_retention"]) {
      const p = await pool.query(
        "SELECT has_table_privilege($1, 'access_log', 'UPDATE') AS u, has_table_privilege($1, 'access_log', 'DELETE') AS d, has_table_privilege($1, 'access_log', 'TRUNCATE') AS t",
        [role],
      );
      expect(p.rows[0]).toEqual({ u: false, d: role === "hbc_retention", t: false });
    }
    for (const table of ["staff_accounts", "staff_sessions"]) {
      for (const role of ["hbc_app", "hbc_worker", "hbc_setup", "hbc_retention"]) {
        const p = await pool.query("SELECT has_table_privilege($1, $2, 'DELETE') AS d", [
          role,
          table,
        ]);
        expect(p.rows[0].d).toBe(false);
      }
    }
  });

  it("lets the app and the worker append to the log, and stops any update or recent delete, even for the owner and the superuser", async () => {
    const insert = `INSERT INTO access_log (access_log_id, at, action, target_type, outcome, channel)
                    VALUES ('alg_SyntheticEntry00000001', now(), 'sign-in-refused', 'other', 'denied', 'web')`;
    expect(await as("hbc_app", insert)).toBe("ok");
    expect(await as("hbc_worker", insert)).toBe("ok");
    expect(await as("hbc_retention", insert)).toBe("42501");
    await logRow("alg_SyntheticEntry00000002", new Date().toISOString());
    for (const role of ["postgres", "hbc_migration_owner", "hbc_retention"]) {
      expect(await as(role, "UPDATE access_log SET outcome = 'denied'")).toBe(
        role === "hbc_retention" ? "42501" : "P0001",
      );
      expect(await as(role, "DELETE FROM access_log")).toBe("P0001");
    }
    expect(await as("postgres", "TRUNCATE access_log CASCADE")).toMatch(/^(P0001|0A000)$/);
  });

  it("lets only the retention role delete a log row older than 180 days, and the function removes exactly those (NFR7.8)", async () => {
    const old = new Date(Date.now() - 181 * 86_400_000).toISOString();
    const recent = new Date(Date.now() - 179 * 86_400_000).toISOString();
    await logRow("alg_SyntheticOldEntry00001", old);
    await logRow("alg_SyntheticNewEntry00001", recent);
    // An old row whose audit copy is still unsent stays until the relay has sent it.
    await logRow("alg_SyntheticOldUnsent0001", old);
    await pool.query(
      "INSERT INTO access_log_outbox (access_log_id, entry, created_at) VALUES ('alg_SyntheticOldUnsent0001', '{}', $1)",
      [old],
    );
    expect(
      await as(
        "hbc_retention",
        "DELETE FROM access_log WHERE access_log_id = 'alg_SyntheticNewEntry00001'",
      ),
    ).toBe("P0001");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE hbc_worker");
      const ran = await client.query("SELECT * FROM access_log_retention()");
      await client.query("COMMIT");
      expect(ran.rows[0].log_rows).toBe(1);
    } finally {
      client.release();
    }
    const left = await pool.query("SELECT access_log_id FROM access_log ORDER BY access_log_id");
    const ids = left.rows.map((r) => r.access_log_id);
    expect(ids).toContain("alg_SyntheticNewEntry00001");
    expect(ids).toContain("alg_SyntheticOldUnsent0001");
    expect(ids).not.toContain("alg_SyntheticOldEntry00001");
  });

  it("marks an audit copy sent once and never edits it; an unsent copy is never removed", async () => {
    await logRow("alg_SyntheticOutboxEntry01", new Date().toISOString());
    await pool.query(
      "INSERT INTO access_log_outbox (access_log_id, entry, created_at) VALUES ('alg_SyntheticOutboxEntry01', '{}', now())",
    );
    expect(await as("hbc_app", "UPDATE access_log_outbox SET sent_at = now()")).toBe("42501");
    expect(
      await as(
        "hbc_worker",
        "UPDATE access_log_outbox SET entry = '{\"x\":1}' WHERE access_log_id = 'alg_SyntheticOutboxEntry01'",
      ),
    ).toBe("42501");
    expect(await as("postgres", "DELETE FROM access_log_outbox WHERE sent_at IS NULL")).toBe(
      "P0001",
    );
    await pool.query(
      "UPDATE access_log_outbox SET sent_at = now() WHERE access_log_id = 'alg_SyntheticOutboxEntry01'",
    );
    expect(
      await as(
        "postgres",
        "UPDATE access_log_outbox SET sent_at = now() WHERE access_log_id = 'alg_SyntheticOutboxEntry01'",
      ),
    ).toBe("P0001");
  });

  it("never deletes an account, and keeps who made it and when (BR9.6)", async () => {
    await pool.query(
      `INSERT INTO staff_accounts (staff_id, display_name, roles, issuer, subject, active, created_at)
       VALUES ($1, 'Synthetic Ops', ARRAY['ops'], 'https://fake-provider.test', 'synthetic-sub-1', true, now())`,
      [STAFF],
    );
    expect(await as("postgres", `DELETE FROM staff_accounts WHERE staff_id = '${STAFF}'`)).toBe(
      "P0001",
    );
    expect(
      await as("hbc_app", `UPDATE staff_accounts SET created_at = now() - interval '1 day'`),
    ).toBe("P0001");
    expect(
      await as(
        "hbc_app",
        `UPDATE staff_accounts SET roles = ARRAY['ops', 'support'] WHERE staff_id = '${STAFF}'`,
      ),
    ).toBe("ok");
  });

  it("holds an account's rules in the table: unique identity, valid roles, deactivation with its time", async () => {
    const add = (id: string, subject: string, roles: string, active = true, deactivated = "NULL") =>
      pool.query(
        `INSERT INTO staff_accounts (staff_id, display_name, roles, issuer, subject, active, created_at, deactivated_at)
         VALUES ($1, 'Synthetic', ${roles}, 'https://fake-provider.test', $2, ${active}, now(), ${deactivated})`,
        [id, subject],
      );
    await expect(
      add("stf_SyntheticDuplicate0001", "synthetic-sub-1", "ARRAY['ops']"),
    ).rejects.toMatchObject({
      code: "23505",
    });
    await expect(
      add("stf_SyntheticBadRoles00001", "s2", "ARRAY['ops','ops']"),
    ).rejects.toMatchObject({
      code: "23514",
    });
    await expect(add("stf_SyntheticBadRoles00002", "s3", "ARRAY['admin']")).rejects.toMatchObject({
      code: "23514",
    });
    await expect(add("stf_SyntheticNoRoles000001", "s4", "ARRAY[]::text[]")).rejects.toMatchObject({
      code: "23514",
    });
    await expect(
      add("stf_SyntheticInactive00001", "s5", "ARRAY['support']", false),
    ).rejects.toMatchObject({
      code: "23514",
    });
  });

  it("never reopens or alters an ended session, and never deletes one (BR9.2)", async () => {
    await pool.query(
      `INSERT INTO staff_sessions (staff_session_id, token_hash, staff_id, started_at, last_activity_at, expires_at)
       VALUES ($1, repeat('c', 64), $2, now(), now(), now() + interval '8 hours')`,
      [SESSION, STAFF],
    );
    expect(
      await as(
        "hbc_app",
        `UPDATE staff_sessions SET token_hash = repeat('d', 64) WHERE staff_session_id = '${SESSION}'`,
      ),
    ).toBe("P0001");
    await pool.query(
      `UPDATE staff_sessions SET ended_at = now(), end_reason = 'signed-out' WHERE staff_session_id = $1`,
      [SESSION],
    );
    for (const sql of [
      `UPDATE staff_sessions SET ended_at = NULL, end_reason = NULL WHERE staff_session_id = '${SESSION}'`,
      `UPDATE staff_sessions SET last_activity_at = now() WHERE staff_session_id = '${SESSION}'`,
      `DELETE FROM staff_sessions WHERE staff_session_id = '${SESSION}'`,
    ]) {
      expect(await as("postgres", sql)).toBe("P0001");
    }
    await expect(
      pool.query(
        `INSERT INTO staff_sessions (staff_session_id, token_hash, staff_id, started_at, last_activity_at, expires_at)
         VALUES ('sts_SyntheticSession000002', repeat('e', 64), $1, now(), now(), now() + interval '9 hours')`,
        [STAFF],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("uses a login state once, within 10 minutes, and binds a step-up to its session (NFR7.14)", async () => {
    const insert = (hash: string, purpose: string, session: string | null, life = "10 minutes") =>
      pool.query(
        `INSERT INTO login_states (state_hash, purpose, staff_session_id, created_at, expires_at)
         VALUES ($1, $2, $3, now(), now() + interval '${life}')`,
        [hash, purpose, session],
      );
    await insert("1".repeat(64), "sign-in", null);
    await expect(insert("2".repeat(64), "sign-in", null, "11 minutes")).rejects.toMatchObject({
      code: "23514",
    });
    await expect(insert("3".repeat(64), "step-up", null)).rejects.toMatchObject({ code: "23514" });
    await pool.query(`UPDATE login_states SET used_at = now() WHERE state_hash = $1`, [
      "1".repeat(64),
    ]);
    expect(
      await as(
        "postgres",
        `UPDATE login_states SET used_at = now() WHERE state_hash = '${"1".repeat(64)}'`,
      ),
    ).toBe("P0001");
    expect(await as("hbc_app", `DELETE FROM login_states`)).toBe("42501");
  });

  it("refuses a counter keyed by a raw client address", async () => {
    await expect(
      pool.query(
        "INSERT INTO rate_counters (counter_key, window_start, count) VALUES ('sign-in:203.0.113.9', now(), 1)",
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});
