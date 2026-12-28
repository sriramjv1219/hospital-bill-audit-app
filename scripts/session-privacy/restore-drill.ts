// The restore drill (code-generation Step 54; NFR3.3; infrastructure-specification "Restore
// runbook", cicd-pipeline stage 8). There are no backups: the target is an empty, working session
// store within 2 hours. On a TEST environment with synthetic sessions only, the drill:
//
//   1. reads how many sessions are live and ENDING (counts only; the IDs stay in memory to check
//      step 4), then drops the `session_privacy` schema and every owner schema of OWNER_SCHEMAS;
//   2. runs the bootstrap (infra/session-privacy/bootstrap.sql) as the environment's administrator,
//      then the deploy gate: the configuration check before the migrations, migrations/session-
//      privacy/ and each owner schema's sequence, and the check after them;
//   3. times steps 1 and 2 against the 2-hour target;
//   4. checks that a probe session starts and ends (the post-deploy check's probe), that the lost
//      sessions' old cookies answer 401, and that feedback-insights keeps no row of them.
//
// It prints the step lines, the counts and the time taken; never a session ID, cookie value,
// password or connection URL. Runbook steps 4 (pointing the app and the worker at the store) and 6
// (the other owners' clean-up) are on the yearly drill checklist in units/session-privacy/README.md.
// `tests/db/session-privacy/restoreDrill.test.ts` runs it on the throwaway PostgreSQL. It refuses
// to run unless SESSION_PRIVACY_RESTORE_DRILL=test-environment is set, so it is never pointed at a
// store with families' sessions by mistake.
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { SESSION_BOOTSTRAP_FILE } from "@/units/session-privacy/store/migrate";
import type { CheckProfile } from "./config-check";
import { deployGate, sessionSteps, type MigrationStep } from "./deploy-gate";
import { OWNER_SCHEMAS } from "./owner-migration";
import { checkProbe, type CheckResult, type SendRequest } from "./post-deploy-check";

/** NFR3.3: an empty, working store within 2 hours. */
export const RESTORE_TARGET_MS = 2 * 60 * 60 * 1_000;

/** The guard variable and its only accepted value. */
export const DRILL_GUARD_ENV = "SESSION_PRIVACY_RESTORE_DRILL";
export const DRILL_GUARD_VALUE = "test-environment";

/** The feedback-insights owner schema whose rows of lost sessions must be gone (step 4). */
const FEEDBACK_SCHEMA = "session_feedback_insights";

type Env = Readonly<Record<string, string | undefined>>;

/** What the drill is given. */
export interface RestoreDrillDeps {
  /** The test environment's administrator URL for the session database (drops and bootstrap). */
  readonly adminUrl: string;
  /** The step URLs of the deploy gate (check, migration and owner migration logins). */
  readonly env: Env;
  /** `ci` on the throwaway server; `launch` on a hosted test environment. */
  readonly profile: CheckProfile;
  /** Sends a request to the test environment's app, as the post-deploy check does. */
  readonly send: SendRequest;
  readonly probeToken: string;
  readonly now?: () => number;
  /** The migration sequences; session-privacy's and the owners' by default. */
  readonly migrations?: readonly MigrationStep[];
}

/** The drill's outcome. */
export interface RestoreDrillReport {
  readonly passed: boolean;
  /** How many sessions were lost, by state (counts only). */
  readonly lost: { readonly active: number; readonly ending: number };
  /** Steps 1 and 2: from the drop to the check after the migrations. */
  readonly restoreMs: number;
  readonly withinTarget: boolean;
  readonly checks: readonly CheckResult[];
  readonly lines: readonly string[];
}

async function withClient<T>(url: string, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

const quoteIdent = (name: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`not a schema name: ${name}`);
  return `"${name}"`;
};

/** The sessions the store holds now, by state; the IDs are kept in memory for step 4 only. */
async function readLost(
  client: Client,
): Promise<{ ids: string[]; active: number; ending: number }> {
  const exists = await client.query(
    "SELECT to_regclass('session_privacy.session') IS NOT NULL AS e",
  );
  if (exists.rows[0]?.e !== true) return { ids: [], active: 0, ending: 0 };
  const { rows } = await client.query<{ session_id: string; state: string }>(
    "SELECT session_id, state FROM session_privacy.session",
  );
  return {
    ids: rows.map((r) => r.session_id),
    active: rows.filter((r) => r.state === "ACTIVE").length,
    ending: rows.filter((r) => r.state === "ENDING").length,
  };
}

/** Step 4: each old cookie answers 401 on GET /session/status. */
export async function checkOldCookies(
  send: SendRequest,
  cookies: readonly string[],
): Promise<CheckResult> {
  const name = "old cookies";
  let wrong = 0;
  for (const cookie of cookies) {
    const answer = await send({ method: "GET", path: "/session/status", origin: "own", cookie });
    if (answer.status !== 401) wrong += 1;
  }
  return wrong === 0
    ? { name, passed: true, detail: `${cookies.length} old cookie(s) answered 401` }
    : {
        name,
        passed: false,
        detail: `${wrong} of ${cookies.length} old cookie(s) did not answer 401`,
      };
}

/** Step 4: feedback-insights keeps no row or closed marker of the lost sessions. */
async function checkFeedbackRows(client: Client, ids: readonly string[]): Promise<CheckResult> {
  const name = "feedback-insights rows";
  const s = quoteIdent(FEEDBACK_SCHEMA);
  const { rows } = await client.query<{ n: string }>(
    `SELECT (SELECT count(*) FROM ${s}.guarded_row WHERE session_id = ANY($1))
          + (SELECT count(*) FROM ${s}.closed_session WHERE session_id = ANY($1)) AS n`,
    [ids],
  );
  const kept = Number(rows[0]?.n ?? 0);
  return kept === 0
    ? { name, passed: true, detail: "no row of the lost sessions" }
    : { name, passed: false, detail: `${kept} row(s) of the lost sessions kept` };
}

/** Runs the drill; see the file header. Refuses unless the guard variable is set. */
export async function restoreDrill(
  deps: RestoreDrillDeps,
  guardEnv: Env = process.env,
): Promise<RestoreDrillReport> {
  const now = deps.now ?? Date.now;
  const lines: string[] = [];
  const checks: CheckResult[] = [];
  const refuse = (detail: string): RestoreDrillReport => ({
    passed: false,
    lost: { active: 0, ending: 0 },
    restoreMs: 0,
    withinTarget: false,
    checks: [{ name: "drill", passed: false, detail }],
    lines: [`restore drill refused: ${detail}`],
  });
  if (guardEnv[DRILL_GUARD_ENV] !== DRILL_GUARD_VALUE) {
    return refuse(
      `set ${DRILL_GUARD_ENV}=${DRILL_GUARD_VALUE}; the drill runs on a test environment only`,
    );
  }

  // 1. Read the counts, then drop the schemas.
  const started = now();
  const lost = await withClient(deps.adminUrl, async (client) => {
    const read = await readLost(client);
    await client.query(
      [
        "DROP SCHEMA IF EXISTS session_privacy CASCADE",
        ...OWNER_SCHEMAS.map(({ schema }) => `DROP SCHEMA IF EXISTS ${quoteIdent(schema)} CASCADE`),
      ].join(";\n"),
    );
    return read;
  });
  lines.push(
    `1. dropped session_privacy and ${OWNER_SCHEMAS.length} owner schema(s): ${lost.active} live and ${lost.ending} ENDING session(s) lost`,
  );

  // 2. The bootstrap, then the deploy gate (check, migrations, check).
  await withClient(deps.adminUrl, (client) =>
    client.query(readFileSync(SESSION_BOOTSTRAP_FILE, "utf8")),
  );
  lines.push("2. bootstrap run");
  const gate = await deployGate({
    profile: deps.profile,
    env: deps.env,
    migrations: deps.migrations ?? sessionSteps(),
  });
  lines.push(...gate.lines.map((line) => `   ${line}`));
  checks.push({
    name: "deploy gate",
    passed: gate.passed,
    detail: gate.passed ? "checks and migrations passed" : `stopped at ${gate.stoppedAt}`,
  });

  // 3. The time against the target.
  const restoreMs = now() - started;
  const withinTarget = restoreMs <= RESTORE_TARGET_MS;
  checks.push({
    name: "restore time",
    passed: withinTarget,
    detail: `${Math.round(restoreMs / 1_000)} s against ${RESTORE_TARGET_MS / 1_000} s`,
  });
  lines.push(`3. restore took ${Math.round(restoreMs / 1_000)} s (target 2 hours)`);

  // 4. The probe, the old cookies, feedback-insights' rows.
  if (gate.passed) {
    const probe = await checkProbe(deps.send, deps.probeToken, now);
    checks.push(probe.result);
    checks.push(await checkOldCookies(deps.send, lost.ids));
    checks.push(await withClient(deps.adminUrl, (client) => checkFeedbackRows(client, lost.ids)));
  }
  for (const check of checks)
    lines.push(`${check.passed ? "pass" : "FAIL"} ${check.name}: ${check.detail}`);
  const passed = gate.passed && checks.every((check) => check.passed);
  lines.push(
    passed
      ? `restore drill passed; tell the founder: ${lost.active + lost.ending} session(s) must start again`
      : "restore drill FAILED",
  );
  return {
    passed,
    lost: { active: lost.active, ending: lost.ending },
    restoreMs,
    withinTarget,
    checks,
    lines,
  };
}
