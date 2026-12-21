// Applies the document-intake migrations in migrations/document-intake/ (code-generation Step 7).
// Run by the deployment's migration step under the di_migrate login, whose credential comes from
// the environment (the platform's secret store), never from a file:
//   DOCUMENT_INTAKE_MIGRATION_DATABASE_URL=... npm run document-intake:migrate
import { INTAKE_MIGRATION_URL_ENV } from "@/units/document-intake/config";
import { applyIntakeMigrations } from "@/units/document-intake/store/migrate";

/** Applies what is not yet applied; answers the line the command prints. */
export async function migrateCommand(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string> {
  const url = env[INTAKE_MIGRATION_URL_ENV];
  if (!url) throw new Error(`migrate: set ${INTAKE_MIGRATION_URL_ENV} (from the secret store)`);
  const report = await applyIntakeMigrations(url);
  return `document-intake migrate: applied ${report.applied.length} (${report.applied.join(", ") || "none"}); already applied ${report.alreadyApplied.length}`;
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
