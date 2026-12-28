// Step 51: the deploy gate, the CI configuration check and the post-deploy stuck-endings count on
// the throwaway PostgreSQL (Steps 49 and 50; cicd-pipeline sections 2 to 6; Infrastructure Design
// R-01, R-05, R-09). The gate runs session-privacy's real sequences under their own migration logins,
// with passwords made in this run. Synthetic sessions only; nothing is deployed.
import { newId } from "@/contracts/server/ids/newId";
import { ciConfigCheck } from "@/scripts/session-privacy/ci-config-check";
import { deployGate, sessionSteps } from "@/scripts/session-privacy/deploy-gate";
import { checkStuckEndings } from "@/scripts/session-privacy/post-deploy-check";
import { stuckEndings } from "@/scripts/session-privacy/stuck-endings";
import {
  adminUrl,
  createSpTestDatabase,
  describeDb,
  sqlState,
  type SpTestDatabase,
} from "./spDbHarness";

describeDb("the deploy gate on the throwaway server (R-05)", () => {
  let db: SpTestDatabase;
  beforeEach(async () => {
    db = await createSpTestDatabase({ migrate: false });
  });
  afterEach(async () => {
    await db?.drop();
  });

  const gateEnv = async () => ({
    SESSION_PRIVACY_CHECK_DATABASE_URL: await db.urlFor("session_privacy_check"),
    SESSION_PRIVACY_MIGRATION_DATABASE_URL: await db.urlFor("session_privacy_migrate"),
    SESSION_FEEDBACK_INSIGHTS_MIGRATION_DATABASE_URL: await db.urlFor(
      "session_feedback_insights_migrate",
    ),
  });

  it("runs the pre-migration check, the migrations and the post-migration check, and again as a no-op", async () => {
    const env = await gateEnv();
    const first = await deployGate({ profile: "ci", env, migrations: sessionSteps() });
    expect(first.passed).toBe(true);
    expect(first.lines.join("\n")).toContain("session-feedback-insights migrate: applied 1");
    const again = await deployGate({ profile: "ci", env, migrations: sessionSteps() });
    expect(again.passed).toBe(true);
    expect(again.lines.join("\n")).toContain("session-privacy migrate: applied 0");
    expect(again.lines.join("\n")).not.toMatch(/postgres(ql)?:\/\//);
  });

  it("never migrates after a failed pre-migration check: the previous release keeps serving", async () => {
    const admin = db.admin();
    await admin.query(`ALTER DATABASE ${db.name} SET log_lock_waits = on`);
    const report = await deployGate({
      profile: "ci",
      env: await gateEnv(),
      migrations: sessionSteps(),
    });
    expect(report).toMatchObject({ passed: false, stoppedAt: "pre-migration" });
    expect(await sqlState(admin, "SELECT 1 FROM session_privacy.sp_schema_migrations")).toBe(
      "42P01",
    );
  });

  it("stops at the post-migration check when a listed grant is missing after the migrations", async () => {
    const env = await gateEnv();
    expect((await deployGate({ profile: "ci", env, migrations: sessionSteps() })).passed).toBe(
      true,
    );
    const admin = db.admin();
    await admin.query("REVOKE UPDATE ON session_privacy.alert_state FROM session_privacy_worker");
    const report = await deployGate({ profile: "ci", env, migrations: sessionSteps() });
    expect(report).toMatchObject({ passed: false, stoppedAt: "post-migration" });
  });
});

describeDb("the stuck count and the CI configuration check", () => {
  it("stuck-endings --count-only prints 0, then 1 once a session is ENDING for an hour", async () => {
    const db = await createSpTestDatabase();
    try {
      const store = await db.store("session_privacy_worker");
      const run = async () => {
        let out = "";
        const code = await stuckEndings(["--count-only"], {
          store,
          now: () => Date.now(),
          streams: { out: (t) => void (out += t), err: () => undefined },
          isTTY: false,
        });
        expect(code).toBe(0);
        return out;
      };
      expect(await checkStuckEndings(run)).toMatchObject({ passed: true });
      const sessionId = newId("SessionId");
      const old = Date.now() - 2 * 60 * 60 * 1000;
      expect((await store.createSession({ sessionId, now: old, isProbe: false })).ok).toBe(true);
      expect((await store.markEnding(sessionId, { reason: "idle", now: old })).ok).toBe(true);
      const out = await run();
      expect(out).toBe("1\n");
      expect(out).not.toContain(sessionId);
      expect(await checkStuckEndings(async () => out)).toMatchObject({ passed: false });
    } finally {
      await db.drop();
    }
  });

  // Last in the file: it sets new passwords for the check and migration logins, which the
  // harness's own cache in this file would no longer match.
  it("passes the CI entry: bootstrap, pre-migration check, migrations, post-migration check", async () => {
    const report = await ciConfigCheck(adminUrl()!);
    expect(report.passed).toBe(true);
    expect(report.lines.filter((l) => l.startsWith("session-privacy configuration check"))).toEqual(
      [
        expect.stringContaining("(ci, pre-migration): passed"),
        expect.stringContaining("(ci, post-migration): passed"),
      ],
    );
  });
});
