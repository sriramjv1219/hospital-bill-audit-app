// Applies the session-privacy migrations in migrations/session-privacy/ (code-generation Step 10).
// Run by the deployment's migration step under the session_privacy_migrate login, after the
// administrator has run infra/session-privacy/bootstrap.sql once, and before each owner applies its
// own owner-schema migrations (security-design section 2, "Grant order across migrations"). The
// credential comes from the environment (the platform's secret store), never from a file:
//   SESSION_PRIVACY_MIGRATION_DATABASE_URL=... npm run session-privacy:migrate
import { readMigrationDatabaseUrl } from "@/units/session-privacy/config";
import { applySessionMigrations } from "@/units/session-privacy/store/migrate";

/** Applies what is not yet applied; answers the line the command prints. */
export async function migrateCommand(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string> {
  const url = readMigrationDatabaseUrl(env);
  if (!url.ok) throw new Error(`migrate: ${url.error.reason} (from the secret store)`);
  const report = await applySessionMigrations(url.value);
  return `session-privacy migrate: applied ${report.applied.length} (${report.applied.join(", ") || "none"}); already applied ${report.alreadyApplied.length}`;
}

// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
if (require.main === module) {
  migrateCommand()
    .then((line) => console.log(line))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "failed");
      process.exitCode = 1;
    });
}
