// Step 14: the bootstrap and the migrations from empty, again as a no-op, and the owner migration's
// need for CREATEROLE (R-04). Synthetic only; the throwaway database is dropped afterwards.
import { createSpTestDatabase, describeDb, type SpTestDatabase } from "./spDbHarness";

describeDb("session-privacy migrations", () => {
  let db: SpTestDatabase;
  afterEach(async () => {
    await db?.drop();
  });

  it("applies from empty, then again as a no-op, and the bootstrap is safe to run again", async () => {
    db = await createSpTestDatabase({ migrate: false });
    expect(await db.migrate()).toEqual({
      applied: ["0001_tables_roles_grants.sql"],
      alreadyApplied: [],
    });
    expect(await db.migrateOwner()).toEqual({
      applied: ["0001_owner_schema.sql"],
      alreadyApplied: [],
    });
    expect(await db.migrate()).toEqual({
      applied: [],
      alreadyApplied: ["0001_tables_roles_grants.sql"],
    });
    expect(await db.migrateOwner()).toEqual({
      applied: [],
      alreadyApplied: ["0001_owner_schema.sql"],
    });
    await db.runAsAdmin((await import("./spDbHarness")).BOOTSTRAP_SQL);
    const admin = db.admin();
    const tables = await admin.query<{ schema: string; table: string; owner: string }>(
      `SELECT schemaname AS schema, tablename AS table, tableowner AS owner FROM pg_tables
       WHERE schemaname IN ('session_privacy', 'session_feedback_insights') ORDER BY 1, 2`,
    );
    expect(tables.rows).toEqual([
      {
        schema: "session_feedback_insights",
        table: "closed_session",
        owner: "session_feedback_insights_owner",
      },
      {
        schema: "session_feedback_insights",
        table: "guarded_row",
        owner: "session_feedback_insights_owner",
      },
      {
        schema: "session_feedback_insights",
        table: "owner_schema_migrations",
        owner: "session_feedback_insights_owner",
      },
      { schema: "session_privacy", table: "alert_state", owner: "session_privacy_migrate" },
      { schema: "session_privacy", table: "consent_record", owner: "session_privacy_migrate" },
      { schema: "session_privacy", table: "owner_attempt", owner: "session_privacy_migrate" },
      { schema: "session_privacy", table: "patient_declaration", owner: "session_privacy_migrate" },
      { schema: "session_privacy", table: "session", owner: "session_privacy_migrate" },
      { schema: "session_privacy", table: "session_call_count", owner: "session_privacy_migrate" },
      { schema: "session_privacy", table: "session_rate_count", owner: "session_privacy_migrate" },
      { schema: "session_privacy", table: "session_start_count", owner: "session_privacy_migrate" },
      {
        schema: "session_privacy",
        table: "sp_schema_migrations",
        owner: "session_privacy_migrate",
      },
    ]);
    const indexes = await admin.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'session_privacy'
       AND indexdef LIKE '%WHERE%' ORDER BY 1`,
    );
    expect(indexes.rows.map((r) => r.indexname)).toEqual([
      "session_active_idle",
      "session_ending_claim",
      "session_ending_order",
      "session_ending_since",
    ]);
    const cascades = await admin.query<{ table: string; action: string }>(
      `SELECT conrelid::regclass::text AS table, confdeltype AS action FROM pg_constraint
       WHERE contype = 'f' AND connamespace = 'session_privacy'::regnamespace ORDER BY 1`,
    );
    expect(cascades.rows).toEqual([
      { table: "session_privacy.consent_record", action: "c" },
      { table: "session_privacy.owner_attempt", action: "c" },
      { table: "session_privacy.patient_declaration", action: "c" },
      { table: "session_privacy.session_rate_count", action: "c" },
    ]);
  });

  it("fails the owner migration without CREATEROLE, and applies it once CREATEROLE is back (R-04)", async () => {
    db = await createSpTestDatabase({ migrate: false });
    await db.migrate();
    await db.runAsAdmin("ALTER ROLE session_feedback_insights_migrate NOCREATEROLE");
    try {
      await expect(db.migrateOwner()).rejects.toMatchObject({ code: "42501" });
    } finally {
      await db.runAsAdmin("ALTER ROLE session_feedback_insights_migrate CREATEROLE");
    }
    const admin = db.admin();
    const nothing = await admin.query(
      `SELECT 1 FROM pg_tables WHERE schemaname = 'session_feedback_insights'`,
    );
    expect(nothing.rowCount).toBe(0);
    expect((await db.migrateOwner()).applied).toEqual(["0001_owner_schema.sql"]);
  });
});
