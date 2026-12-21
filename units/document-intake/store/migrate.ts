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
 * document-intake's migrations (code-generation Step 7; infrastructure-specification "Schema
 * changes"): `migrations/document-intake/`, forward only, each file and its record in one
 * transaction, through the shared runner. Every file runs as `di_owner` through SET LOCAL ROLE,
 * under the `di_migrate` login; roles are made by `infra/document-intake/roles.sql`, never by a
 * migration (R-05). Run only by the migration step, never by the web app or the worker.
 */

/** The document-intake migration folder. */
export const INTAKE_MIGRATIONS_DIR = path.join(process.cwd(), "migrations", "document-intake");

/** How the document-intake migrations are applied. */
export const INTAKE_MIGRATION_PLAN: MigrationPlan = {
  label: "document-intake",
  table: "document_intake.di_schema_migrations",
  ownerRole: "di_owner",
  firstFile: "0001_schema_and_grants.sql",
  firstFileAsLogin: false,
  readAsOwner: true,
};

/** Reads the numbered SQL files in order. */
export function readIntakeMigrations(dir = INTAKE_MIGRATIONS_DIR): MigrationFile[] {
  return readMigrations(dir, INTAKE_MIGRATION_PLAN);
}

/** Applies what is not yet applied; a changed applied file is refused before anything runs. */
export function applyIntakeMigrations(
  connectionString: string,
  migrations: readonly MigrationFile[] = readIntakeMigrations(),
): Promise<MigrationReport> {
  return applyMigrations(connectionString, INTAKE_MIGRATION_PLAN, migrations);
}
