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
 * case-processing's migrations (code-generation Step 11; infrastructure-specification "Schema
 * changes"; change note CN-CP7): `migrations/case-processing/`, forward only, each file and its
 * record in one transaction, through the shared runner, with the unit's own migrations table. The
 * first file runs its role part as the `cp_migrate` login (which may create roles) and then sets
 * `cp_owner` itself; every later file runs as `cp_owner` through SET LOCAL ROLE. The schema and
 * `cp_owner` come from `infra/case-processing/bootstrap.sql`, run first by the administrator. Run
 * only by the migration step, never by the app or the worker.
 */

/** The case-processing migration folder. */
export const PROCESSING_MIGRATIONS_DIR = path.join(process.cwd(), "migrations", "case-processing");

/** The bootstrap file the administrator runs before the first migration. */
export const PROCESSING_BOOTSTRAP_FILE = path.join(
  process.cwd(),
  "infra",
  "case-processing",
  "bootstrap.sql",
);

/** How the case-processing migrations are applied. */
export const PROCESSING_MIGRATION_PLAN: MigrationPlan = {
  label: "case-processing",
  table: "case_processing.cp_schema_migrations",
  ownerRole: "cp_owner",
  firstFile: "0001_tables_roles_grants.sql",
  firstFileAsLogin: true,
  readAsOwner: true,
};

/** Reads the numbered SQL files in order. */
export function readProcessingMigrations(dir = PROCESSING_MIGRATIONS_DIR): MigrationFile[] {
  return readMigrations(dir, PROCESSING_MIGRATION_PLAN);
}

/** Applies what is not yet applied; a changed applied file is refused before anything runs. */
export function applyProcessingMigrations(
  connectionString: string,
  migrations: readonly MigrationFile[] = readProcessingMigrations(),
): Promise<MigrationReport> {
  return applyMigrations(connectionString, PROCESSING_MIGRATION_PLAN, migrations);
}
