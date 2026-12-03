// Applies the numbered SQL migrations to the rules-access store (cicd-pipeline section 3). Run by the
// deployment step under the migration owner's credential, which comes from the environment (the
// platform's secret store), never from a file:
//   RULES_ACCESS_MIGRATION_DATABASE_URL=... npm run rules-access:migrate
import { applyMigrations } from "@/units/rules-access/store/migrate";

const url = process.env.RULES_ACCESS_MIGRATION_DATABASE_URL;
if (!url) {
  console.error("migrate: set RULES_ACCESS_MIGRATION_DATABASE_URL (from the secret store)");
  process.exit(1);
}
// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
async function main(url: string): Promise<void> {
  const report = await applyMigrations(url);
  console.log(
    `migrate: applied ${report.applied.length} (${report.applied.join(", ") || "none"}); already applied ${report.alreadyApplied.length}`,
  );
}

main(url).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "failed");
  process.exitCode = 1;
});
