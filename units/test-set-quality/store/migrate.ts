import "server-only";
import path from "node:path";
import {
  applyMigrations,
  readMigrations,
  type MigrationFile,
  type MigrationPlan,
  type MigrationReport,
} from "@/contracts/server/store/migrate";

/*
 * The test-set store's migrations (code-generation Q5 A; Step 7; cicd-pipeline section 4). Since
 * document-intake's code-generation Step 7 (Q7) the runner itself is the shared one in
 * `contracts/server/store/migrate.ts`; this module calls it with the same behaviour as before. It
 * applies `migrations/test-set/` in order, forward only, each file in one transaction, and keeps
 * its own table `test_set.ts_schema_migrations` apart from rules-access's and the record store's.
 *
 * `0001_roles.sql` creates the roles and the schema, so it runs as the connecting administrative
 * login; every later file, and the migrations table itself, run as the owner role `hbc_ts_owner`
 * through `SET LOCAL ROLE`. A file whose checksum changed after it was applied is refused before
 * anything runs. A failing file rolls back whole and stops the run, so the schema is exactly as it
 * was before that file. Run only by the migration step, never by the app or the worker.
 */

/** One numbered test-set migration file and its checksum. */
export type TestSetMigrationFile = MigrationFile;

/** What applying the test-set migrations did. */
export type TestSetMigrationReport = MigrationReport;

/** The test-set migration folder. */
export const TEST_SET_MIGRATIONS_DIR = path.join(process.cwd(), "migrations", "test-set");

/** How the test-set migrations are applied. */
export const TEST_SET_MIGRATION_PLAN: MigrationPlan = {
  label: "test-set",
  table: "test_set.ts_schema_migrations",
  ownerRole: "hbc_ts_owner",
  firstFile: "0001_roles.sql",
  firstFileAsLogin: true,
};

/** Reads the numbered SQL files (`0001_name.sql`) in order; the numbers must run 1, 2, 3, ... */
export function readTestSetMigrations(dir = TEST_SET_MIGRATIONS_DIR): TestSetMigrationFile[] {
  return readMigrations(dir, TEST_SET_MIGRATION_PLAN);
}

/**
 * Applies the test-set migrations that are not yet applied, in order. A changed file that was
 * already applied is refused before anything runs; a failing file is rolled back and thrown.
 */
export async function applyTestSetMigrations(
  connectionString: string,
  migrations: readonly TestSetMigrationFile[] = readTestSetMigrations(),
): Promise<TestSetMigrationReport> {
  return applyMigrations(connectionString, TEST_SET_MIGRATION_PLAN, migrations);
}
