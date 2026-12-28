// The configuration check of the CI `database` job (code-generation Step 49; cicd-pipeline section
// 2, "The database job"; Infrastructure Design R-01). Against the job's throwaway PostgreSQL, which
// `npm run test:db:up` starts with the server settings of the infrastructure specification, it makes
// a database of its own, runs `infra/session-privacy/bootstrap.sql` as the throwaway administrator,
// sets a password made in this run for the check and migration logins (R-04), and then runs the real
// deploy gate with `--profile ci` over session-privacy's sequences:
//
//   config-check --profile ci --phase pre-migration   (before any migration)
//   migrations/session-privacy/, then migrations/session-feedback-insights/
//   config-check --profile ci --phase post-migration  (after them)
//
// and drops the database. It prints the two check reports and the migration lines; never a password.
// The other units' migrations are run by their own database steps.
//   node scripts/rules-access/test-db.mjs up
//   npx tsx --conditions=react-server --import ./scripts/lib/server-only-hook.mjs \
//     scripts/session-privacy/ci-config-check.ts
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { newId } from "@/contracts/server/ids/newId";
import { ownerSchemaRoles } from "@/contracts/server/store/ownerSchemaTemplate";
import { CHECK_DATABASE_URL_ENV, MIGRATION_DATABASE_URL_ENV } from "@/units/session-privacy/config";
import { SESSION_BOOTSTRAP_FILE } from "@/units/session-privacy/store/migrate";
import { deployGate, ownerMigrationEnv, sessionSteps, type DeployGateReport } from "./deploy-gate";
import { OWNER_SCHEMAS } from "./owner-migration";

const CONNECTION_FILE = path.join(process.cwd(), ".rules-access-test-db.json");

/** The throwaway administrator's URL: the environment first, then the file `test:db:up` wrote. */
export function throwawayAdminUrl(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  if (env.RULES_ACCESS_TEST_DATABASE_URL) return env.RULES_ACCESS_TEST_DATABASE_URL;
  if (!existsSync(CONNECTION_FILE)) return undefined;
  return (JSON.parse(readFileSync(CONNECTION_FILE, "utf8")) as { url: string }).url;
}

async function asAdmin(url: string, sql: string): Promise<void> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

/** Runs the CI check on a database of its own on the throwaway server, then drops it. */
export async function ciConfigCheck(adminUrl: string): Promise<DeployGateReport> {
  const name = `hbc_sp_cfg_${Date.now().toString(36)}`;
  await asAdmin(adminUrl, `CREATE DATABASE ${name}`);
  const dbUrl = new URL(adminUrl);
  dbUrl.pathname = `/${name}`;
  try {
    await asAdmin(dbUrl.toString(), readFileSync(SESSION_BOOTSTRAP_FILE, "utf8"));
    const logins: Record<string, string> = {
      [CHECK_DATABASE_URL_ENV]: "session_privacy_check",
      [MIGRATION_DATABASE_URL_ENV]: "session_privacy_migrate",
      ...Object.fromEntries(
        OWNER_SCHEMAS.map(({ schema }) => [
          ownerMigrationEnv(schema),
          ownerSchemaRoles(schema).migrate,
        ]),
      ),
    };
    const env: Record<string, string> = {};
    for (const [variable, login] of Object.entries(logins)) {
      // 22 URL-safe characters from the contracts ID maker, for this throwaway server only. The
      // login names are a fixed list and the password is URL-safe, so neither needs quoting.
      const password = newId("JobId").slice("job_".length);
      await asAdmin(dbUrl.toString(), `ALTER ROLE ${login} PASSWORD '${password}'`);
      const url = new URL(dbUrl.toString());
      url.username = login;
      url.password = password;
      env[variable] = url.toString();
    }
    return await deployGate({ profile: "ci", env, migrations: sessionSteps() });
  } finally {
    await asAdmin(adminUrl, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  }
}

// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
/* istanbul ignore next -- the command-line entry; ciConfigCheck is tested */
if (require.main === module) {
  const adminUrl = throwawayAdminUrl();
  if (!adminUrl) {
    console.error("ci-config-check: no throwaway database (run `npm run test:db:up` first)");
    process.exitCode = 2;
  } else {
    ciConfigCheck(adminUrl)
      .then((report) => {
        for (const line of report.lines) console.log(line);
        console.log(
          report.passed
            ? "session-privacy configuration check passed (ci, before and after the migrations)"
            : `session-privacy configuration check stopped at ${report.stoppedAt}`,
        );
        process.exitCode = report.passed ? 0 : 1;
      })
      .catch((error: unknown) => {
        const code = (error as { code?: string }).code;
        console.error(`ci-config-check: failed${code ? ` (${code})` : ""}`);
        process.exitCode = 1;
      });
  }
}
