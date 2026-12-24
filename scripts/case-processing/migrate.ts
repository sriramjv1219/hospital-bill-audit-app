// Applies the case-processing migrations in migrations/case-processing/ (code-generation Step 11).
// Run by the deployment's migration step under the cp_migrate login, after the administrator has
// run infra/case-processing/bootstrap.sql once. The credential comes from the environment (the
// platform's secret store), never from a file:
//   CASE_PROCESSING_MIGRATION_DATABASE_URL=... npm run case-processing:migrate
import { readMigrationDatabaseUrl } from "@/units/case-processing/config";
import { applyProcessingMigrations } from "@/units/case-processing/store/migrate";

/** Applies what is not yet applied; answers the line the command prints. */
export async function migrateCommand(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string> {
  const url = readMigrationDatabaseUrl(env);
  if (!url.ok) throw new Error(`migrate: ${url.error.reason} (from the secret store)`);
  const report = await applyProcessingMigrations(url.value);
  return `case-processing migrate: applied ${report.applied.length} (${report.applied.join(", ") || "none"}); already applied ${report.alreadyApplied.length}`;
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
