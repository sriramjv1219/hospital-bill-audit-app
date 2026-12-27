// Step 14: the role matrix (security-design sections 2 and 3; R-03, R-04, R-06): every statement a
// role's row lists, as that role, including both counter upserts as the app role; everything else
// refused; remove_expired() for session_privacy_worker only; the check login reads settings and no
// table; the timeouts and connection limits read back. Synthetic rows only.
import type { Pool } from "pg";
import { newId } from "@/contracts/server/ids/newId";
import { createSpTestDatabase, describeDb, sqlState, type SpTestDatabase } from "./spDbHarness";

const SP = "session_privacy";
const FI = "session_feedback_insights";

describeDb("session-privacy roles and grants", () => {
  let db: SpTestDatabase;
  let app: Pool;
  let worker: Pool;
  beforeAll(async () => {
    db = await createSpTestDatabase();
    app = await db.as("session_privacy_app");
    worker = await db.as("session_privacy_worker");
  });
  afterAll(async () => {
    await db?.drop();
  });

  const session = async (pool: Pool) => {
    const id = newId("SessionId");
    expect(
      await sqlState(
        pool,
        `INSERT INTO ${SP}.session (session_id, created_at, last_activity_at) VALUES ($1, now(), now())`,
        [id],
      ),
    ).toBe("ok");
    return id;
  };

  it.each(["app", "worker"] as const)(
    "lets the %s role use the session tables in full",
    async (who) => {
      const pool = who === "app" ? app : worker;
      const id = await session(pool);
      const statements: [string, unknown[]][] = [
        [`UPDATE ${SP}.session SET revision = revision + 1 WHERE session_id = $1`, [id]],
        [`SELECT * FROM ${SP}.session WHERE session_id = $1`, [id]],
        [
          `INSERT INTO ${SP}.consent_record (session_id, notice_version, consent_wording_version,
          processing_consent, notice_shown_at, processing_decided_at) VALUES ($1, 'n', 'c', 'given', now(), now())`,
          [id],
        ],
        [
          `INSERT INTO ${SP}.patient_declaration (session_id, relationship, authorised_to_share, complete, declared_at)
         VALUES ($1, 'self', true, true, now())`,
          [id],
        ],
        [
          `INSERT INTO ${SP}.session_rate_count (session_id, minute_start, count) VALUES ($1, date_trunc('minute', now()), 1)
         ON CONFLICT (session_id, minute_start) DO UPDATE SET count = session_rate_count.count + 1`,
          [id],
        ],
        [
          `UPDATE ${SP}.session SET state = 'ENDING', ending_reason = 'idle', ending_since = now() WHERE session_id = $1`,
          [id],
        ],
        [
          `INSERT INTO ${SP}.owner_attempt (session_id, owner, attempts) VALUES ($1, 'bill-analysis', 1)`,
          [id],
        ],
        // Both counter upserts read the existing row, so they need SELECT on it (R-06).
        [
          `INSERT INTO ${SP}.session_call_count (minute_start, calls, failed) VALUES (date_trunc('minute', now()), 1, 0)
         ON CONFLICT (minute_start) DO UPDATE SET calls = session_call_count.calls + 1`,
          [],
        ],
        [
          `INSERT INTO ${SP}.session_start_count (minute_start, count) VALUES (date_trunc('minute', now()), 1)
         ON CONFLICT (minute_start) DO UPDATE SET count = session_start_count.count + 1`,
          [],
        ],
        [`DELETE FROM ${SP}.session WHERE session_id = $1`, [id]],
      ];
      for (const [sql, values] of statements)
        expect([sql, await sqlState(pool, sql, values)]).toEqual([sql, "ok"]);
    },
  );

  it("refuses the app role the counters' reads and deletes for the gauges, and the alert state", async () => {
    for (const sql of [
      `DELETE FROM ${SP}.session_call_count`,
      `DELETE FROM ${SP}.session_start_count`,
      `SELECT * FROM ${SP}.alert_state`,
      `INSERT INTO ${SP}.alert_state VALUES ('alert.x', now())`,
    ]) {
      expect([sql, await sqlState(app, sql)]).toEqual([sql, "42501"]);
    }
  });

  it("lets the worker read and delete the counters and keep the alert state, but never delete it", async () => {
    for (const sql of [
      `DELETE FROM ${SP}.session_call_count WHERE minute_start < now() RETURNING *`,
      `DELETE FROM ${SP}.session_start_count WHERE minute_start < now() - interval '15 minutes'`,
      `INSERT INTO ${SP}.alert_state VALUES ('alert.session-privacy.start-surge', now())
       ON CONFLICT (alert_name) DO UPDATE SET last_raised_at = EXCLUDED.last_raised_at`,
    ]) {
      expect([sql, await sqlState(worker, sql)]).toEqual([sql, "ok"]);
    }
    expect(await sqlState(worker, `DELETE FROM ${SP}.alert_state`)).toBe("42501");
  });

  it("refuses both runtime roles any DDL, and the owner schema's tables", async () => {
    for (const pool of [app, worker]) {
      for (const sql of [
        `CREATE TABLE ${SP}.x (id int)`,
        `ALTER TABLE ${SP}.session ADD COLUMN x int`,
        `DROP TABLE ${SP}.alert_state`,
        `TRUNCATE ${SP}.session`,
        `SELECT * FROM ${FI}.guarded_row`,
        `CREATE TABLE public.x (id int)`,
      ]) {
        expect([sql, await sqlState(pool, sql)]).toEqual([sql, "42501"]);
      }
    }
  });

  it("gives remove_expired() to session_privacy_worker only", async () => {
    expect(await sqlState(worker, `SELECT ${FI}.remove_expired()`)).toBe("ok");
    for (const login of [
      "session_privacy_app",
      "session_feedback_insights_app",
      "session_feedback_insights_worker",
    ] as const) {
      const pool = await db.as(login);
      expect([login, await sqlState(pool, `SELECT ${FI}.remove_expired()`)]).toEqual([
        login,
        "42501",
      ]);
    }
    const admin = db.admin();
    const fresh = `hbc_sp_probe_${Date.now().toString(36)}`;
    await admin.query(`CREATE ROLE ${fresh} LOGIN`);
    try {
      await admin.query(`SET ROLE ${fresh}`);
      expect(await sqlState(admin, `SELECT ${FI}.remove_expired()`)).toBe("42501");
    } finally {
      await admin.query("RESET ROLE");
      await admin.query(`DROP ROLE ${fresh}`);
    }
  });

  it("lets the owner's own roles use their two tables and nothing of session_privacy", async () => {
    const ownerApp = await db.as("session_feedback_insights_app");
    const id = newId("SessionId");
    expect(
      await sqlState(
        ownerApp,
        `INSERT INTO ${FI}.guarded_row (entity, session_id, key, value) VALUES ('FindingRating', $1, 'k', '{}')`,
        [id],
      ),
    ).toBe("ok");
    expect(await sqlState(ownerApp, `SELECT * FROM ${SP}.session`)).toBe("42501");
    expect(await sqlState(ownerApp, `DROP TABLE ${FI}.guarded_row`)).toBe("42501");
  });

  it("lets session_privacy_check read settings and replication views, and no table", async () => {
    const check = await db.as("session_privacy_check");
    for (const sql of [
      "SHOW log_statement",
      "SHOW shared_preload_libraries",
      "SELECT count(*) FROM pg_replication_slots",
      "SELECT count(*) FROM pg_stat_replication",
      "SELECT count(*) FROM pg_publication",
    ]) {
      expect([sql, await sqlState(check, sql)]).toEqual([sql, "ok"]);
    }
    for (const sql of [`SELECT * FROM ${SP}.session`, `SELECT * FROM ${FI}.closed_session`]) {
      expect([sql, await sqlState(check, sql)]).toEqual([sql, "42501"]);
    }
  });

  it("reads back the timeouts, the connection limits and the role attributes", async () => {
    const admin = db.admin();
    const roles = await admin.query<{
      rolname: string;
      rolconnlimit: number;
      rolsuper: boolean;
      rolcreaterole: boolean;
      rolbypassrls: boolean;
      rolinherit: boolean;
    }>(
      `SELECT rolname, rolconnlimit, rolsuper, rolcreaterole, rolbypassrls, rolinherit FROM pg_roles
       WHERE rolname IN ('session_privacy_app', 'session_privacy_worker', 'session_feedback_insights_app',
                         'session_feedback_insights_worker') ORDER BY rolname`,
    );
    expect(
      roles.rows.map((r) => [
        r.rolname,
        r.rolconnlimit,
        r.rolsuper,
        r.rolcreaterole,
        r.rolbypassrls,
        r.rolinherit,
      ]),
    ).toEqual([
      ["session_feedback_insights_app", 8, false, false, false, false],
      ["session_feedback_insights_worker", 17, false, false, false, false],
      ["session_privacy_app", 20, false, false, false, false],
      ["session_privacy_worker", 38, false, false, false, false],
    ]);
    for (const login of [
      "session_privacy_app",
      "session_privacy_worker",
      "session_feedback_insights_app",
    ] as const) {
      const pool = await db.as(login);
      const shown = await pool.query<{ s: string; l: string; i: string }>(
        "SELECT current_setting('statement_timeout') AS s, current_setting('lock_timeout') AS l, current_setting('idle_in_transaction_session_timeout') AS i",
      );
      expect([login, shown.rows[0]]).toEqual([login, { s: "5s", l: "2s", i: "10s" }]);
    }
    const max = await admin.query<{ max_connections: string }>("SHOW max_connections");
    expect(Number(max.rows[0]?.max_connections)).toBeGreaterThanOrEqual(250);
  });
});
