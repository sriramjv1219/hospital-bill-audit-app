// Applies the test-set store migrations in migrations/test-set/ (test-set-quality code-generation
// Step 7; Q5). Run by the deployment's migration step under the migration owner's login, whose
// credential comes from the environment (the platform's secret store), never from a file:
//   TEST_SET_MIGRATION_DATABASE_URL=... npm run test-set-quality:migrate
import { TEST_SET_MIGRATION_URL_ENV } from "@/units/test-set-quality/config";
import { applyTestSetMigrations } from "@/units/test-set-quality/store/migrate";

/** Applies what is not yet applied; answers the line the command prints. */
export async function migrateCommand(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string> {
  const url = env[TEST_SET_MIGRATION_URL_ENV];
  if (!url) throw new Error(`migrate: set ${TEST_SET_MIGRATION_URL_ENV} (from the secret store)`);
  const report = await applyTestSetMigrations(url);
  return `test-set-quality migrate: applied ${report.applied.length} (${report.applied.join(", ") || "none"}); already applied ${report.alreadyApplied.length}`;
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
