// Applies the record-store migrations in migrations/records/ (feedback-insights cicd-pipeline;
// Infra R-04). Run by the deployment's migration step under the migration owner's login, whose
// credential comes from the environment (the platform's secret store), never from a file:
//   RECORD_STORE_MIGRATION_DATABASE_URL=... npm run feedback-insights:migrate
import { applyRecordMigrations } from "@/units/feedback-insights/store/migrate";

/** The migration owner's connection string. */
export const MIGRATION_URL_ENV = "RECORD_STORE_MIGRATION_DATABASE_URL";

/** Applies what is not yet applied; answers the line the command prints. */
export async function migrateCommand(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string> {
  const url = env[MIGRATION_URL_ENV];
  if (!url) throw new Error(`migrate: set ${MIGRATION_URL_ENV} (from the secret store)`);
  const report = await applyRecordMigrations(url);
  return `feedback-insights migrate: applied ${report.applied.length} (${report.applied.join(", ") || "none"}); already applied ${report.alreadyApplied.length}`;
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
