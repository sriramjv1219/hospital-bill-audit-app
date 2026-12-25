// case-processing's post-deploy checks (cicd-pipeline section 6, step 4; monitoring-design
// "Post-deploy checks that touch monitoring"; code-generation Step 49; Infrastructure Design
// review-02 R-15 via Q3 A, and R-18). Run after each staging and production deploy, once hosting is
// decided, by the host's post-deploy command (or the protected CI job). Never run against a real
// environment until then: the tests run every check against the throwaway store and stubs.
//
// Each check answers `passed`, `failed` or `blocked`. Only the probe can be `blocked`: while
// `ADAPTER_ALLOW_LIST.launch` is empty no reader is approved for real bills, so the probe's synthetic
// job cannot run in `launch`; the check reports "probe blocked: no approved reader in `launch`" and
// does not fail a staging deploy. In production a blocked probe fails (the release gate already
// refuses a production tag while the list is empty).
//
// The checks:
//   1. `POST /processing` answers 403 to a foreign Origin and 401 without a session;
//   2. `case-processing.workers` shows the configured count within 2 minutes of the deploy start;
//   3. a `case-processing.queue` gauge arrived in every minute through the deploy;
//   4. the probe's synthetic job reaches the first look and its `job.first-look` arrives;
//   5. every registered scheduled job has its `scheduled_job_run` row, and each one-minute job ran
//      within 2 minutes of the new worker starting (rows read under `cp_operations`, R-18);
//   6. the per-role timeouts and connection limits, and the table and column grants of
//      security-design section 1, read from the catalogue under `cp_migrate`;
//   7. a plain connection (`sslmode=disable`) is refused (R-18);
//   8. the worker's configuration has `APP_BUILD_PROFILE=launch`, `NEXT_TELEMETRY_DISABLED=1`, time
//      scale 1 and the in-app worker off.
// No check reads or prints a session, file or page ID, a credential or bill content.
import { Client, type Pool } from "pg";
import { ADAPTER_ALLOW_LIST, type BuildProfile } from "@/contracts/server/config/runtimeConfig";
import { PROCESS_ENV, SETTING_ENV } from "@/units/case-processing/config";
import {
  OPERATIONS_JOB_FIELDS,
  SESSION_FIELDS,
  WORKER_HELD_JOB_FIELDS,
  WORKER_JOB_FIELDS,
} from "@/units/case-processing/store/grants";
import { inAppWorkerAllowed } from "@/units/case-processing/worker/inAppWorker";
import type { StreamItem } from "@/scripts/lib/check-alerts";

/** How one check ended. */
export type CheckStatus = "passed" | "failed" | "blocked";

/** One check's answer: its name, status and a short reason with no ID or secret in it. */
export interface CheckResult {
  readonly name: string;
  readonly status: CheckStatus;
  readonly detail: string;
}

/** The environment a deploy went to. */
export type DeployEnvironment = "staging" | "production";

/** The whole answer. */
export interface PostDeployReport {
  readonly environment: DeployEnvironment;
  readonly checks: readonly CheckResult[];
  readonly passed: boolean;
}

const MINUTE = 60_000;
/** The worker count must show within this of the deploy start (cicd section 6). */
export const WORKER_COUNT_WITHIN_MS = 2 * MINUTE;
/** One-minute scheduled jobs must run within this of the new worker starting. */
export const ONE_MINUTE_JOBS_WITHIN_MS = 2 * MINUTE;

/** The probe's message while no reader is approved in `launch` (Q3 A). */
export const PROBE_BLOCKED = "probe blocked: no approved reader in `launch`";

const passed = (name: string, detail: string): CheckResult => ({ name, status: "passed", detail });
const failed = (name: string, detail: string): CheckResult => ({ name, status: "failed", detail });

/** Whether a report passes: no failure, and in production no blocked check either. */
export function reportPasses(
  environment: DeployEnvironment,
  checks: readonly CheckResult[],
): boolean {
  return checks.every(
    (c) => c.status === "passed" || (c.status === "blocked" && environment === "staging"),
  );
}

// ---------- 1. The route boundary ----------

/** Calls `POST /processing` with or without a session cookie and an Origin, answering the status. */
export type ProcessingStatus = (request: {
  readonly origin: "own" | "foreign";
  readonly withSession: boolean;
}) => Promise<number>;

/** Check 1: 403 for a foreign Origin, 401 with no session. */
export async function checkRouteBoundary(status: ProcessingStatus): Promise<CheckResult> {
  const name = "route boundary";
  const foreign = await status({ origin: "foreign", withSession: true });
  if (foreign !== 403) return failed(name, `a foreign Origin answered ${foreign}, not 403`);
  const noSession = await status({ origin: "own", withSession: false });
  if (noSession !== 401) return failed(name, `no session answered ${noSession}, not 401`);
  return passed(name, "foreign Origin 403, no session 401");
}

// ---------- 2 and 3. The gauges ----------

/** Check 2: a workers gauge at the configured count within 2 minutes of the deploy start. */
export function checkWorkerCount(
  events: readonly StreamItem[],
  configured: number,
  deployStartedAt: number,
): CheckResult {
  const name = "worker count";
  const shown = events.find(
    (e) =>
      e.name === "case-processing.workers" &&
      e.at >= deployStartedAt &&
      e.at - deployStartedAt <= WORKER_COUNT_WITHIN_MS &&
      typeof e.fields?.count === "number" &&
      e.fields.count >= configured,
  );
  return shown
    ? passed(name, `${configured} live worker(s) shown within 2 minutes`)
    : failed(name, `the configured count (${configured}) was not shown within 2 minutes`);
}

/** Check 3: a queue gauge in every whole minute from the deploy start to `until`. */
export function checkQueueGauges(
  events: readonly StreamItem[],
  deployStartedAt: number,
  until: number,
): CheckResult {
  const name = "queue gauges";
  const minutes = Math.floor((until - deployStartedAt) / MINUTE);
  if (minutes < 1) return failed(name, "the deploy window is shorter than a minute");
  const seen = new Set(
    events
      .filter((e) => e.name === "case-processing.queue" && e.at >= deployStartedAt && e.at < until)
      .map((e) => Math.floor((e.at - deployStartedAt) / MINUTE)),
  );
  const missing = Array.from({ length: minutes }, (_, m) => m).filter((m) => !seen.has(m));
  return missing.length === 0
    ? passed(name, `a queue gauge in each of ${minutes} minute(s)`)
    : failed(name, `no queue gauge in ${missing.length} of ${minutes} minute(s)`);
}

// ---------- 4. The probe ----------

/** Starts the probe's synthetic job; answers when it was queued, or the code it failed with. */
export type ProbeStart = () => Promise<
  { readonly ok: true; readonly at: number } | { readonly ok: false; readonly code: string }
>;

/** Check 4 (R-15 via Q3 A). */
export async function checkProbe(deps: {
  readonly profile: BuildProfile;
  readonly start: ProbeStart;
  /** The events seen until the probe's wait ends. */
  readonly eventsAfter: (since: number) => Promise<readonly StreamItem[]>;
  readonly allowList?: Readonly<Record<BuildProfile, readonly string[]>>;
}): Promise<CheckResult> {
  const name = "probe first look";
  const allowList = deps.allowList ?? ADAPTER_ALLOW_LIST;
  if (allowList[deps.profile].length === 0)
    return { name, status: "blocked", detail: PROBE_BLOCKED };
  const started = await deps.start();
  if (!started.ok) return failed(name, `the probe could not start (${started.code})`);
  const events = await deps.eventsAfter(started.at);
  const firstLook = events.find(
    (e) => e.name === "job.first-look" && e.at >= started.at && e.fields?.billKind === "typed",
  );
  return firstLook
    ? passed(name, "the probe's job.first-look arrived")
    : failed(name, "no job.first-look arrived for the probe");
}

// ---------- 5. Scheduled jobs ----------

/** A `scheduled_job_run` row as the check reads it. */
export interface RunRow {
  readonly name: string;
  readonly lastStartedAt?: number;
}

/** A registered scheduled job: its name and interval. */
export interface ExpectedJob {
  readonly name: string;
  readonly intervalMs: number;
}

/** Check 5. */
export function checkScheduledJobs(
  rows: readonly RunRow[],
  expected: readonly ExpectedJob[],
  newWorkerStartedAt: number,
): CheckResult {
  const name = "scheduled jobs";
  const byName = new Map(rows.map((r) => [r.name, r]));
  const missing = expected.filter((j) => !byName.has(j.name)).map((j) => j.name);
  if (missing.length > 0) return failed(name, `no run row for: ${missing.join(", ")}`);
  const late = expected
    .filter((j) => j.intervalMs <= MINUTE)
    .filter((j) => {
      const started = byName.get(j.name)!.lastStartedAt;
      return started === undefined || started < newWorkerStartedAt;
    })
    .map((j) => j.name);
  if (late.length > 0)
    return failed(name, `not run since the new worker started: ${late.join(", ")}`);
  return passed(name, `${expected.length} run row(s); the one-minute jobs ran on the new worker`);
}

/**
 * Waits until 2 minutes after the new worker started, so the one-minute jobs have had their run,
 * then reads the rows.
 */
export async function scheduledJobsAfterStart(deps: {
  readonly readRows: () => Promise<readonly RunRow[]>;
  readonly expected: readonly ExpectedJob[];
  readonly newWorkerStartedAt: number;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}): Promise<CheckResult> {
  const wait = deps.newWorkerStartedAt + ONE_MINUTE_JOBS_WITHIN_MS - deps.now();
  if (wait > 0) await deps.sleep(wait);
  return checkScheduledJobs(await deps.readRows(), deps.expected, deps.newWorkerStartedAt);
}

// ---------- 6. The catalogue ----------

const snake = (field: string) => field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const columns = (fields: Iterable<string>) => [...new Set([...fields].map(snake))].sort();

/** Each role's limit and settings (infrastructure-specification "Processing record store settings"). */
export const EXPECTED_ROLE_SETTINGS: Readonly<
  Record<string, { readonly connectionLimit: number; readonly settings: readonly string[] }>
> = {
  cp_operations: {
    connectionLimit: 24,
    settings: [
      "idle_in_transaction_session_timeout=30s",
      "lock_timeout=5s",
      "statement_timeout=5s",
    ],
  },
  cp_job: {
    connectionLimit: 18,
    settings: [
      "idle_in_transaction_session_timeout=30s",
      "lock_timeout=5s",
      "statement_timeout=5s",
    ],
  },
  cp_migrate: { connectionLimit: 2, settings: ["idle_in_transaction_session_timeout=30s"] },
};

/** A role's table privileges and update columns, by table. */
export interface RoleGrants {
  readonly tables: Readonly<Record<string, readonly string[]>>;
  readonly updates: Readonly<Record<string, readonly string[]>>;
}

/**
 * The grants of security-design section 1. The job and session update columns come from the unit's
 * own lists (store/grants.ts), so the in-memory store, the migration and this check agree.
 */
export const EXPECTED_GRANTS: Readonly<Record<"cp_operations" | "cp_job", RoleGrants>> = {
  cp_operations: {
    tables: {
      processing_closed_session: ["DELETE", "INSERT", "SELECT"],
      processing_job: ["DELETE", "INSERT", "SELECT"],
      processing_rate_count: ["DELETE", "INSERT", "SELECT"],
      scheduled_job_run: ["SELECT"],
      session_processing: ["DELETE", "INSERT", "SELECT"],
      worker_heartbeat: ["SELECT"],
    },
    updates: {
      processing_job: columns(OPERATIONS_JOB_FIELDS),
      processing_rate_count: ["count", "window_start"],
      session_processing: columns([...SESSION_FIELDS.operations, "revision"]),
    },
  },
  cp_job: {
    tables: {
      processing_job: ["SELECT"],
      scheduled_job_run: ["INSERT", "SELECT", "UPDATE"],
      session_processing: ["SELECT"],
      worker_heartbeat: ["DELETE", "INSERT", "SELECT", "UPDATE"],
    },
    updates: {
      processing_job: columns([...WORKER_JOB_FIELDS, ...WORKER_HELD_JOB_FIELDS]),
      session_processing: columns([...SESSION_FIELDS.job, "revision"]),
    },
  },
};

/** What the catalogue holds for the unit's roles. */
export interface CatalogueView {
  readonly roles: Readonly<
    Record<string, { readonly connectionLimit: number; readonly settings: readonly string[] }>
  >;
  readonly grants: Readonly<Record<string, RoleGrants>>;
}

const same = (a: readonly string[] = [], b: readonly string[] = []) =>
  a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i]);

/** Check 6a: the per-role timeouts and connection limits. */
export function checkRoleSettings(view: CatalogueView): CheckResult {
  const name = "role settings";
  const wrong = Object.entries(EXPECTED_ROLE_SETTINGS)
    .filter(([role, want]) => {
      const have = view.roles[role];
      return (
        !have ||
        have.connectionLimit !== want.connectionLimit ||
        !same(have.settings, want.settings)
      );
    })
    .map(([role]) => role);
  return wrong.length === 0
    ? passed(name, "timeouts and connection limits as specified")
    : failed(name, `settings differ for: ${wrong.join(", ")}`);
}

/** Check 6b: the table and column grants, exactly. */
export function checkGrants(view: CatalogueView): CheckResult {
  const name = "column grants";
  const wrong: string[] = [];
  for (const [role, want] of Object.entries(EXPECTED_GRANTS)) {
    const have = view.grants[role] ?? { tables: {}, updates: {} };
    for (const kind of ["tables", "updates"] as const) {
      const tables = new Set([...Object.keys(want[kind]), ...Object.keys(have[kind])]);
      for (const table of tables)
        if (!same(want[kind][table], have[kind][table])) wrong.push(`${role} ${kind} ${table}`);
    }
  }
  return wrong.length === 0
    ? passed(name, "table and column grants match security-design section 1")
    : failed(name, `grants differ: ${wrong.join("; ")}`);
}

/** Reads the catalogue for the unit's roles; `pool` signs in as `cp_migrate`. */
export async function readCatalogue(
  pool: Pool,
  schema = "case_processing",
): Promise<CatalogueView> {
  const roleRows = await pool.query<{
    rolname: string;
    rolconnlimit: number;
    settings: string[] | null;
  }>(
    `SELECT r.rolname, r.rolconnlimit,
            (SELECT s.setconfig FROM pg_db_role_setting s WHERE s.setrole = r.oid AND s.setdatabase = 0) AS settings
     FROM pg_roles r WHERE r.rolname = ANY($1)`,
    [Object.keys(EXPECTED_ROLE_SETTINGS)],
  );
  const roles = Object.fromEntries(
    roleRows.rows.map((r) => [
      r.rolname,
      { connectionLimit: r.rolconnlimit, settings: r.settings ?? [] },
    ]),
  );
  const grants: Record<
    string,
    { tables: Record<string, string[]>; updates: Record<string, string[]> }
  > = {};
  for (const role of Object.keys(EXPECTED_GRANTS)) {
    const tableRows = await pool.query<{ tbl: string; priv: string }>(
      `SELECT c.relname AS tbl, a.privilege_type AS priv
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       CROSS JOIN LATERAL aclexplode(c.relacl) a
       WHERE n.nspname = $1 AND c.relkind = 'r'
         AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $2)`,
      [schema, role],
    );
    const columnRows = await pool.query<{ tbl: string; col: string }>(
      `SELECT c.relname AS tbl, att.attname AS col
       FROM pg_attribute att JOIN pg_class c ON c.oid = att.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       CROSS JOIN LATERAL aclexplode(att.attacl) a
       WHERE n.nspname = $1 AND a.privilege_type = 'UPDATE'
         AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = $2)`,
      [schema, role],
    );
    const tables: Record<string, string[]> = {};
    for (const r of tableRows.rows) (tables[r.tbl] ??= []).push(r.priv);
    const updates: Record<string, string[]> = {};
    for (const r of columnRows.rows) (updates[r.tbl] ??= []).push(r.col);
    grants[role] = { tables, updates };
  }
  return { roles, grants };
}

/** Reads the `scheduled_job_run` rows; `pool` signs in as `cp_operations` (R-18). */
export async function readRunRows(pool: Pool): Promise<RunRow[]> {
  const rows = await pool.query<{ name: string; last_started_at: Date | null }>(
    "SELECT name, last_started_at FROM case_processing.scheduled_job_run",
  );
  return rows.rows.map((r) => ({
    name: r.name,
    ...(r.last_started_at ? { lastStartedAt: r.last_started_at.getTime() } : {}),
  }));
}

// ---------- 7. Plain connections ----------

/** How a plain connection attempt ended. */
export type PlainAttempt = "refused" | "accepted" | "unreachable";

/** Check 7 (R-18): a plain connection must be refused by the server, not just unreachable. */
export function checkPlainConnection(attempt: PlainAttempt): CheckResult {
  const name = "plain connection";
  if (attempt === "refused") return passed(name, "a plain connection was refused");
  if (attempt === "accepted") return failed(name, "a plain connection was accepted");
  return failed(name, "the store could not be reached, so the refusal was not shown");
}

/**
 * Tries the store with `sslmode=disable` and the given login. A server refusal (an authentication
 * or `pg_hba` refusal, SQLSTATE class 28, or a message naming SSL or encryption) is `refused`; a
 * network error is `unreachable`. Nothing of the connection string is logged.
 */
export async function tryPlainConnection(url: string, timeoutMs = 5_000): Promise<PlainAttempt> {
  const plain = new URL(url);
  plain.searchParams.delete("sslmode");
  plain.searchParams.set("sslmode", "disable");
  const client = new Client({
    connectionString: plain.toString(),
    connectionTimeoutMillis: timeoutMs,
  });
  client.on("error", () => undefined);
  try {
    await client.connect();
    return "accepted";
  } catch (error) {
    const code = String((error as { code?: unknown }).code ?? "");
    const message = error instanceof Error ? error.message : "";
    if (code.startsWith("28") || /ssl|encrypt|pg_hba/i.test(message)) return "refused";
    return "unreachable";
  } finally {
    await client.end().catch(() => undefined);
  }
}

// ---------- 8. The worker's configuration ----------

/** Check 8: the worker's configuration names, read from the host (values of secrets never read). */
export function checkWorkerConfig(env: Readonly<Record<string, string | undefined>>): CheckResult {
  const name = "worker configuration";
  const wrong: string[] = [];
  if (env.APP_BUILD_PROFILE !== "launch") wrong.push("APP_BUILD_PROFILE is not launch");
  if (env.NEXT_TELEMETRY_DISABLED !== "1") wrong.push("NEXT_TELEMETRY_DISABLED is not 1");
  const scale = env[SETTING_ENV.timeScale];
  if (scale !== undefined && scale !== "" && Number(scale) !== 1)
    wrong.push(`${SETTING_ENV.timeScale} is not 1`);
  if (env[PROCESS_ENV] !== "worker") wrong.push(`${PROCESS_ENV} is not worker`);
  if (inAppWorkerAllowed("launch")) wrong.push("the in-app worker is allowed in launch");
  return wrong.length === 0
    ? passed(name, "launch, telemetry off, time scale 1, in-app worker off")
    : failed(name, wrong.join("; "));
}

// ---------- The whole run ----------

/** Everything the run reads, injected so tests use the throwaway store and stubs. */
export interface PostDeployDeps {
  readonly environment: DeployEnvironment;
  readonly profile: BuildProfile;
  readonly deployStartedAt: number;
  readonly newWorkerStartedAt: number;
  readonly configuredWorkers: number;
  readonly expectedJobs: readonly ExpectedJob[];
  readonly processingStatus: ProcessingStatus;
  /** The logged events since a time, from the logging service. */
  readonly eventsSince: (since: number) => Promise<readonly StreamItem[]>;
  readonly probe: ProbeStart;
  readonly readRunRows: () => Promise<readonly RunRow[]>;
  readonly readCatalogue: () => Promise<CatalogueView>;
  readonly plainAttempt: () => Promise<PlainAttempt>;
  readonly workerEnv: Readonly<Record<string, string | undefined>>;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly allowList?: Readonly<Record<BuildProfile, readonly string[]>>;
}

/** Runs every check in order; one check's failure does not stop the others. */
export async function runPostDeployChecks(deps: PostDeployDeps): Promise<PostDeployReport> {
  const checks: CheckResult[] = [];
  const attempt = async (name: string, run: () => Promise<CheckResult> | CheckResult) => {
    try {
      checks.push(await run());
    } catch (error) {
      const code = String((error as { code?: unknown }).code ?? "error");
      checks.push(failed(name, `the check could not run (${code})`));
    }
  };
  await attempt("route boundary", () => checkRouteBoundary(deps.processingStatus));
  await attempt("scheduled jobs", () =>
    scheduledJobsAfterStart({
      readRows: deps.readRunRows,
      expected: deps.expectedJobs,
      newWorkerStartedAt: deps.newWorkerStartedAt,
      now: deps.now,
      sleep: deps.sleep,
    }),
  );
  const events = await deps.eventsSince(deps.deployStartedAt);
  await attempt("worker count", () =>
    checkWorkerCount(events, deps.configuredWorkers, deps.deployStartedAt),
  );
  await attempt("queue gauges", () => checkQueueGauges(events, deps.deployStartedAt, deps.now()));
  await attempt("probe first look", () =>
    checkProbe({
      profile: deps.profile,
      start: deps.probe,
      eventsAfter: deps.eventsSince,
      ...(deps.allowList ? { allowList: deps.allowList } : {}),
    }),
  );
  await attempt("role settings", async () => checkRoleSettings(await deps.readCatalogue()));
  await attempt("column grants", async () => checkGrants(await deps.readCatalogue()));
  await attempt("plain connection", async () => checkPlainConnection(await deps.plainAttempt()));
  await attempt("worker configuration", () => checkWorkerConfig(deps.workerEnv));
  return { environment: deps.environment, checks, passed: reportPasses(deps.environment, checks) };
}

/** The report as lines for the deploy log: one line per check, no ID or secret. */
export function formatReport(report: PostDeployReport): string {
  const lines = report.checks.map((c) => `${c.status.padEnd(7)} ${c.name}: ${c.detail}`);
  lines.push(`post-deploy checks ${report.passed ? "passed" : "failed"} (${report.environment})`);
  return lines.join("\n");
}

/* istanbul ignore next -- the command-line entry, built with hosting; the checks above are tested */
if (require.main === module) {
  console.error(
    "case-processing post-deploy checks: the host's logging service, probe and deploy wiring are " +
      "chosen with hosting (OQ2); until then the checks run only in the tests, against the " +
      "throwaway store.",
  );
  process.exitCode = 1;
}
