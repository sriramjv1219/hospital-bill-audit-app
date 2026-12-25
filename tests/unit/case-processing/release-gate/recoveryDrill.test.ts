// case-processing code-generation Step 51: the recovery drill's order, timing and refusals (NFR3.10;
// cicd-pipeline stage 8). Stubs only here; the real drop, bootstrap, migrations and synthetic check
// run in tests/db/case-processing/recoveryDrill.test.ts on the throwaway store.
import {
  DRILL_TARGET_MS,
  DROP_SCHEMA_SQL,
  drillAllowed,
  formatDrill,
  runRecoveryDrill,
  type DrillDeps,
} from "@/scripts/case-processing/recovery-drill";

const report = (applied: string[]) => ({ applied, alreadyApplied: [] });

function stubs(over: Partial<DrillDeps> = {}) {
  const sql: string[] = [];
  let now = 0;
  const deps: DrillDeps = {
    runAsAdmin: async (text) => void sql.push(text),
    migrate: async () => report(["0001_tables_roles_grants.sql"]),
    syntheticCheck: async () => ({ ok: true, detail: "synthetic" }),
    bootstrapSql: "-- synthetic bootstrap",
    now: () => (now += 1_000),
    ...over,
  };
  return { deps, sql };
}

describe("the recovery drill (NFR3.10)", () => {
  it("drops the schema, bootstraps, migrates from empty and runs the synthetic check, in order", async () => {
    const { deps, sql } = stubs();
    const answer = await runRecoveryDrill(deps);
    expect(answer.ok).toBe(true);
    expect(answer.withinTarget).toBe(true);
    expect(answer.steps.map((s) => s.name)).toEqual([
      "drop",
      "bootstrap",
      "migrate",
      "synthetic check",
    ]);
    expect(sql).toEqual([DROP_SCHEMA_SQL, "-- synthetic bootstrap"]);
  });

  it("stops at the first failed step and records its code", async () => {
    const { deps } = stubs({
      migrate: async () => {
        throw Object.assign(new Error("synthetic"), { code: "28P01" });
      },
    });
    const syntheticCheck = jest.fn();
    const answer = await runRecoveryDrill({ ...deps, syntheticCheck });
    expect(answer.ok).toBe(false);
    expect(answer.steps.map((s) => [s.name, s.ok, s.detail])).toEqual([
      ["drop", true, "the case_processing schema was dropped"],
      ["bootstrap", true, "schema, cp_owner and cp_migrate in place"],
      ["migrate", false, "failed (28P01)"],
    ]);
    expect(syntheticCheck).not.toHaveBeenCalled();
  });

  it("fails when nothing was applied (the schema was not empty) or the check fails", async () => {
    expect((await runRecoveryDrill(stubs({ migrate: async () => report([]) }).deps)).ok).toBe(
      false,
    );
    const failing = stubs({ syntheticCheck: async () => ({ ok: false, detail: "no" }) });
    expect((await runRecoveryDrill(failing.deps)).ok).toBe(false);
  });

  it("fails a drill over the 2-hour target, and says so", async () => {
    let now = 0;
    const answer = await runRecoveryDrill({
      ...stubs().deps,
      now: () => (now += DRILL_TARGET_MS / 4),
    });
    expect(answer.withinTarget).toBe(false);
    expect(answer.ok).toBe(false);
    expect(formatDrill(answer)).toContain("(over the target)");
  });

  it("refuses without confirmation, in launch, or without the credentials", () => {
    const env = {
      APP_BUILD_PROFILE: "test",
      CASE_PROCESSING_DRILL_ADMIN_DATABASE_URL: "postgres://synthetic",
      CASE_PROCESSING_MIGRATION_DATABASE_URL: "postgres://synthetic",
    };
    expect(drillAllowed(env, ["--confirm-test-environment"])).toEqual({ ok: true });
    expect(drillAllowed(env, []).ok).toBe(false);
    expect(
      drillAllowed({ ...env, APP_BUILD_PROFILE: "launch" }, ["--confirm-test-environment"]).ok,
    ).toBe(false);
    expect(drillAllowed({ APP_BUILD_PROFILE: "test" }, ["--confirm-test-environment"])).toEqual({
      ok: false,
      reason: "CASE_PROCESSING_DRILL_ADMIN_DATABASE_URL must be set (from the secret store)",
    });
  });
});
