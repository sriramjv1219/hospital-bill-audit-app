// Step 48: the configuration check against the throwaway PostgreSQL (Step 47; security-design
// section 4; cicd-pipeline section 2; Infrastructure Design R-01, R-08, R-11). Each test file has a
// database of its own, with the bootstrap applied; the check signs in as session_privacy_check with a
// password made in this run. Roles are cluster-wide, so every change to a role is undone in the same
// test. Synthetic data only.
import type { Pool } from "pg";
import {
  configCheckCommand,
  pgCatalogueReader,
  runConfigCheck,
  type ConfigCheckReport,
} from "@/scripts/session-privacy/config-check";
import { createSpTestDatabase, describeDb, type SpTestDatabase } from "./spDbHarness";

const failing = (report: ConfigCheckReport) =>
  report.lines.filter((l) => l.status === "fail").map((l) => l.name);
const notes = (report: ConfigCheckReport) =>
  report.lines.filter((l) => l.status === "note").map((l) => `${l.name} ${l.detail}`);

describeDb("the configuration check (R-01)", () => {
  let db: SpTestDatabase;
  let admin: Pool;
  const check = async (phase: "pre-migration" | "post-migration") =>
    runConfigCheck({
      reader: pgCatalogueReader({ url: await db.urlFor("session_privacy_check") }),
      profile: "ci",
      phase,
    });

  beforeAll(async () => {
    db = await createSpTestDatabase({ migrate: false });
    admin = db.admin();
  });
  afterAll(async () => {
    await db?.drop();
  });

  it("first deploy: pre-migration passes on a bootstrapped server with no migrations, post-migration after them", async () => {
    const pre = await check("pre-migration");
    expect(failing(pre)).toEqual([]);
    expect(pre.passed).toBe(true);
    const tooEarly = await check("post-migration");
    expect(tooEarly.passed).toBe(false);
    expect(failing(tooEarly)).toContain("listed grants");
    await db.migrate();
    await db.migrateOwner();
    const post = await check("post-migration");
    expect(failing(post)).toEqual([]);
    expect(post.passed).toBe(true);
  });

  it("prints setting names and values only", async () => {
    const answer = await configCheckCommand(["--profile", "ci", "--phase", "pre-migration"], {
      SESSION_PRIVACY_CHECK_DATABASE_URL: await db.urlFor("session_privacy_check"),
    });
    expect(answer.exitCode).toBe(0);
    expect(answer.text).toContain("log_statement = none");
    expect(answer.text).toContain("max_connections = 250");
    expect(answer.text).not.toMatch(/postgres(ql)?:\/\//);
    const post = await configCheckCommand(["--profile", "ci", "--phase", "post-migration"], {
      SESSION_PRIVACY_CHECK_DATABASE_URL: await db.urlFor("session_privacy_check"),
    });
    expect(post.exitCode).toBe(0);
  });

  it("rollback: an extra grant left by a later release passes with a note; a missing grant fails", async () => {
    await admin.query("GRANT TRUNCATE ON session_privacy.session TO session_privacy_app");
    try {
      const extra = await check("post-migration");
      expect(extra.passed).toBe(true);
      expect(notes(extra)).toEqual([
        expect.stringContaining("TRUNCATE on table session_privacy.session to session_privacy_app"),
      ]);
    } finally {
      await admin.query("REVOKE TRUNCATE ON session_privacy.session FROM session_privacy_app");
    }
    await admin.query("REVOKE DELETE ON session_privacy.owner_attempt FROM session_privacy_worker");
    try {
      const missing = await check("post-migration");
      expect(missing.passed).toBe(false);
      expect(missing.lines.find((l) => l.name === "listed grants")?.detail).toContain(
        "DELETE on table session_privacy.owner_attempt to session_privacy_worker",
      );
    } finally {
      await admin.query("GRANT DELETE ON session_privacy.owner_attempt TO session_privacy_worker");
    }
  });

  it("fails a right for PUBLIC and remove_expired() executable by another role", async () => {
    await admin.query("GRANT SELECT ON session_privacy.alert_state TO PUBLIC");
    try {
      expect(failing(await check("post-migration"))).toContain("PUBLIC");
    } finally {
      await admin.query("REVOKE SELECT ON session_privacy.alert_state FROM PUBLIC");
    }
    await admin.query(
      "GRANT EXECUTE ON FUNCTION session_feedback_insights.remove_expired() TO session_privacy_app",
    );
    try {
      expect(failing(await check("post-migration"))).toContain("remove_expired()");
    } finally {
      await admin.query(
        "REVOKE EXECUTE ON FUNCTION session_feedback_insights.remove_expired() FROM session_privacy_app",
      );
    }
  });

  it("fails a runtime role that owns something, or has a wrong connection limit or timeout", async () => {
    await admin.query("CREATE TABLE public.sp_owned_by_app (n integer)");
    await admin.query("ALTER TABLE public.sp_owned_by_app OWNER TO session_privacy_app");
    try {
      expect(failing(await check("post-migration"))).toContain("session_privacy_app owns");
    } finally {
      await admin.query("DROP TABLE public.sp_owned_by_app");
    }
    await admin.query("ALTER ROLE session_privacy_worker CONNECTION LIMIT 39");
    await admin.query("ALTER ROLE session_privacy_app SET lock_timeout = '3s'");
    try {
      const wrong = failing(await check("post-migration"));
      expect(wrong).toContain("session_privacy_worker connection limit");
      expect(wrong).toContain("session_privacy_app lock_timeout");
    } finally {
      await admin.query("ALTER ROLE session_privacy_worker CONNECTION LIMIT 38");
      await admin.query("ALTER ROLE session_privacy_app SET lock_timeout = '2s'");
    }
    expect((await check("post-migration")).passed).toBe(true);
  });

  it("fails a role-level log_statement = 'all' and a database-level sampling override", async () => {
    await admin.query("ALTER ROLE session_privacy_app SET log_statement = 'all'");
    try {
      const report = await check("pre-migration");
      expect(failing(report)).toEqual(["pg_db_role_setting"]);
      expect(report.lines.find((l) => l.name === "pg_db_role_setting")?.detail).toContain(
        "log_statement = all for role session_privacy_app",
      );
    } finally {
      await admin.query("ALTER ROLE session_privacy_app RESET log_statement");
    }
    await admin.query(`ALTER DATABASE ${db.name} SET log_min_duration_sample = 0`);
    try {
      // The override is in force on this database's connections, so the setting itself fails too.
      expect(failing(await check("pre-migration")).sort()).toEqual([
        "log_min_duration_sample",
        "pg_db_role_setting",
      ]);
    } finally {
      await admin.query(`ALTER DATABASE ${db.name} RESET log_min_duration_sample`);
    }
    expect((await check("pre-migration")).passed).toBe(true);
  });

  it("in launch, fails the CI server's plain connection and refuses a URL without verify-full", async () => {
    const launch = await runConfigCheck({
      reader: pgCatalogueReader({ url: await db.urlFor("session_privacy_check") }),
      profile: "launch",
      phase: "pre-migration",
    });
    expect(failing(launch)).toEqual(expect.arrayContaining(["ssl", "plain connection"]));
    const refused = await configCheckCommand(["--profile", "launch", "--phase", "pre-migration"], {
      SESSION_PRIVACY_CHECK_DATABASE_URL: await db.urlFor("session_privacy_check"),
    });
    expect(refused.exitCode).toBe(2);
    expect(refused.text).toContain("verify-full");
  });

  it("reads no table: session_privacy_check is refused the session rows", async () => {
    const pool = await db.as("session_privacy_check");
    await expect(pool.query("SELECT count(*) FROM session_privacy.session")).rejects.toMatchObject({
      code: "42501",
    });
  });
});
