// The case-processing recovery drill (NFR3.10; cicd-pipeline stage 8 and section 7, "Data";
// code-generation Step 51). On a test environment only: drop the `case_processing` schema, run the
// bootstrap as the server's administrator, apply the migrations under `cp_migrate` from empty, then
// run one synthetic check through, and time the whole against the 2-hour target. A lost store is
// replaced by an empty one; nothing is restored, and families with a check in progress start again.
//
// Run before launch in a test environment, then once a year, by hand with the checklist in
// units/case-processing/README.md ("Yearly recovery drill"). It refuses to run in `launch` and
// without `--confirm-test-environment`. Credentials come from the environment only:
//   CASE_PROCESSING_DRILL_ADMIN_DATABASE_URL     the test server's administrative login
//   CASE_PROCESSING_MIGRATION_DATABASE_URL       cp_migrate
//   CASE_PROCESSING_OPERATIONS_DATABASE_URL      cp_operations (the synthetic check)
//   CASE_PROCESSING_JOB_DATABASE_URL             cp_job (the synthetic check)
//   APP_BUILD_PROFILE=test npx tsx --conditions=react-server \
//     --import ./scripts/lib/server-only-hook.mjs scripts/case-processing/recovery-drill.ts \
//     --confirm-test-environment
// The synthetic check here is the store round trip below (a synthetic session's job queued under
// cp_operations, claimed under cp_job, and the session deleted); once hosting is decided the
// checklist adds the deployed probe's first look. No real bill is used. Nothing secret is printed.
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { defaultProcessingSettings } from "@/contracts/server/config/processingConfig";
import type { SessionId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import type { MigrationReport } from "@/contracts/server/store/migrate";
import { systemClock } from "@/units/case-processing/boundary";
import { cancel } from "@/units/case-processing/operations/cancel";
import type { OperationsContext } from "@/units/case-processing/operations/context";
import { deleteSessionData } from "@/units/case-processing/operations/deleteSessionData";
import { startJob } from "@/units/case-processing/operations/startJob";
import {
  applyProcessingMigrations,
  PROCESSING_BOOTSTRAP_FILE,
} from "@/units/case-processing/store/migrate";
import type { ProcessingStore } from "@/units/case-processing/store/store";

/** The recovery target (NFR3.10). */
export const DRILL_TARGET_MS = 2 * 60 * 60 * 1000;

/** The statement that loses the store, as the drill simulates it. */
export const DROP_SCHEMA_SQL = "DROP SCHEMA IF EXISTS case_processing CASCADE";

/** One timed step of the drill. */
export interface DrillStep {
  readonly name: "drop" | "bootstrap" | "migrate" | "synthetic check";
  readonly ok: boolean;
  readonly durationMs: number;
  readonly detail: string;
}

/** The drill's record, kept with the release records. */
export interface DrillReport {
  readonly ok: boolean;
  readonly durationMs: number;
  readonly withinTarget: boolean;
  readonly steps: readonly DrillStep[];
}

/** What the drill drives. */
export interface DrillDeps {
  /** Runs SQL as the test server's administrator. */
  readonly runAsAdmin: (sql: string) => Promise<void>;
  /** Applies the migrations under cp_migrate. */
  readonly migrate: () => Promise<MigrationReport>;
  /** Runs one synthetic check through the new store. */
  readonly syntheticCheck: () => Promise<{ readonly ok: boolean; readonly detail: string }>;
  readonly bootstrapSql?: string;
  readonly now?: () => number;
}

/** Runs the drill; it stops at the first failed step. */
export async function runRecoveryDrill(deps: DrillDeps): Promise<DrillReport> {
  const now = deps.now ?? (() => Date.now());
  const bootstrapSql = deps.bootstrapSql ?? readFileSync(PROCESSING_BOOTSTRAP_FILE, "utf8");
  const started = now();
  const steps: DrillStep[] = [];
  const run = async (
    name: DrillStep["name"],
    body: () => Promise<{ ok: boolean; detail: string }>,
  ): Promise<boolean> => {
    const at = now();
    let answer: { ok: boolean; detail: string };
    try {
      answer = await body();
    } catch (error) {
      const code = String((error as { code?: unknown }).code ?? "error");
      answer = { ok: false, detail: `failed (${code})` };
    }
    steps.push({ name, ok: answer.ok, durationMs: now() - at, detail: answer.detail });
    return answer.ok;
  };
  const ok =
    (await run("drop", async () => {
      await deps.runAsAdmin(DROP_SCHEMA_SQL);
      return { ok: true, detail: "the case_processing schema was dropped" };
    })) &&
    (await run("bootstrap", async () => {
      await deps.runAsAdmin(bootstrapSql);
      return { ok: true, detail: "schema, cp_owner and cp_migrate in place" };
    })) &&
    (await run("migrate", async () => {
      const report = await deps.migrate();
      return {
        ok: report.applied.length > 0,
        detail: `applied ${report.applied.length} migration(s) from empty`,
      };
    })) &&
    (await run("synthetic check", deps.syntheticCheck));
  const durationMs = now() - started;
  const withinTarget = durationMs <= DRILL_TARGET_MS;
  return { ok: ok && withinTarget, durationMs, withinTarget, steps };
}

/**
 * The store round trip: a synthetic session's job is queued under cp_operations, claimed under
 * cp_job, cancelled, and the session's data deleted, leaving nothing behind.
 */
export async function storeRoundTrip(
  store: ProcessingStore,
): Promise<{ readonly ok: boolean; readonly detail: string }> {
  const context: OperationsContext = {
    store,
    settings: defaultProcessingSettings("test"),
    clock: systemClock,
  };
  const sessionId = newId("SessionId") as SessionId;
  const started = await startJob(context, { sessionId, from: "bill-model" });
  if (!started.ok)
    return { ok: false, detail: `the job could not be queued (${started.error.code})` };
  const claimed = await store.claimNext("w-drill", context.settings.durations.lease);
  if (!claimed.ok || claimed.value?.jobId !== started.value.jobId)
    return { ok: false, detail: "the queued job could not be claimed" };
  const cancelled = await cancel(context, sessionId);
  if (!cancelled.ok)
    return { ok: false, detail: `the job could not be cancelled (${cancelled.error.code})` };
  const deleted = await deleteSessionData(context, sessionId);
  if (!deleted.ok)
    return { ok: false, detail: `the session could not be deleted (${deleted.error.code})` };
  const left = await store.readSession(sessionId);
  if (!left.ok || left.value.jobs.length > 0 || left.value.processing)
    return { ok: false, detail: "the session left a record behind" };
  return { ok: true, detail: "a synthetic job was queued, claimed, cancelled and deleted" };
}

/** Runs SQL on a short-lived pool. */
export async function runSql(connectionString: string, sql: string): Promise<void> {
  const pool = new Pool({ connectionString, max: 1 });
  try {
    await pool.query(sql);
  } finally {
    await pool.end();
  }
}

/** The drill's report as lines, no ID or secret. */
export function formatDrill(report: DrillReport): string {
  const lines = report.steps.map(
    (s) =>
      `${s.ok ? "ok    " : "FAILED"} ${s.name} (${Math.round(s.durationMs / 1000)} s): ${s.detail}`,
  );
  lines.push(
    `recovery drill ${report.ok ? "passed" : "failed"}: ${Math.round(report.durationMs / 1000)} s ` +
      `against the 2-hour target${report.withinTarget ? "" : " (over the target)"}`,
  );
  return lines.join("\n");
}

/** Whether the command may run: a test environment, confirmed. */
export function drillAllowed(
  env: Readonly<Record<string, string | undefined>>,
  args: readonly string[],
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (!args.includes("--confirm-test-environment"))
    return {
      ok: false,
      reason: "pass --confirm-test-environment: the drill drops the case_processing schema",
    };
  if (env.APP_BUILD_PROFILE === "launch")
    return { ok: false, reason: "the drill never runs in the launch profile" };
  for (const name of [
    "CASE_PROCESSING_DRILL_ADMIN_DATABASE_URL",
    "CASE_PROCESSING_MIGRATION_DATABASE_URL",
  ])
    if (!env[name]) return { ok: false, reason: `${name} must be set (from the secret store)` };
  return { ok: true };
}

/* istanbul ignore next -- the command-line entry, run by hand on a test environment */
if (require.main === module) {
  const allowed = drillAllowed(process.env, process.argv.slice(2));
  if (!allowed.ok) {
    console.error(`recovery drill refused: ${allowed.reason}`);
    process.exitCode = 1;
  } else {
    void (async () => {
      const { createPgProcessingStore } = await import("@/units/case-processing/store/pg/pgStore");
      const { createOperationsClient } =
        await import("@/units/case-processing/store/pg/operationsClient");
      const { createJobClient } = await import("@/units/case-processing/store/pg/jobClient");
      const env = process.env;
      const report = await runRecoveryDrill({
        runAsAdmin: (sql) => runSql(env.CASE_PROCESSING_DRILL_ADMIN_DATABASE_URL!, sql),
        migrate: () => applyProcessingMigrations(env.CASE_PROCESSING_MIGRATION_DATABASE_URL!),
        syntheticCheck: async () => {
          const operations = createOperationsClient({
            process: "worker",
            operationsDatabaseUrl: env.CASE_PROCESSING_OPERATIONS_DATABASE_URL ?? "",
          });
          const job = createJobClient({
            process: "worker",
            jobDatabaseUrl: env.CASE_PROCESSING_JOB_DATABASE_URL ?? "",
          });
          if (!operations.ok || !job.ok)
            return { ok: false, detail: "the store logins are not set" };
          try {
            const store = await createPgProcessingStore({
              operations: operations.value,
              job: job.value,
            });
            if (!store.ok)
              return { ok: false, detail: `the store could not start (${store.error.code})` };
            return await storeRoundTrip(store.value);
          } finally {
            await operations.value.pool.end();
            await job.value.pool.end();
          }
        },
      });
      console.log(formatDrill(report));
      process.exitCode = report.ok ? 0 : 1;
    })();
  }
}
