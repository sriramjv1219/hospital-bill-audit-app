import "@/units/session-privacy/boundary";
import path from "node:path";
import {
  applyMigrations,
  readMigrations,
  type MigrationFile,
  type MigrationPlan,
  type MigrationReport,
} from "@/contracts/server/store/migrate";

/*
 * session-privacy's migrations (code-generation Step 10; infrastructure-specification "Schema
 * changes"): `migrations/session-privacy/`, forward only, each file and its record in one
 * transaction, through the shared runner, with the unit's own migrations table. The
 * session_privacy_migrate login owns the schema (infra/session-privacy/bootstrap.sql, run first by
 * the administrator), so every file runs as that login and it owns every table. Run only by the
 * migration step, never by the app or the worker.
 */

/** The session-privacy migration folder. */
export const SESSION_MIGRATIONS_DIR = path.join(process.cwd(), "migrations", "session-privacy");

/** The bootstrap file the administrator runs before the first migration. */
export const SESSION_BOOTSTRAP_FILE = path.join(
  process.cwd(),
  "infra",
  "session-privacy",
  "bootstrap.sql",
);

/** How the session-privacy migrations are applied. */
export const SESSION_MIGRATION_PLAN: MigrationPlan = {
  label: "session-privacy",
  table: "session_privacy.sp_schema_migrations",
  ownerRole: "session_privacy_migrate",
  firstFile: "0001_tables_roles_grants.sql",
  firstFileAsLogin: true,
  readAsOwner: false,
};

/** Reads the numbered SQL files in order. */
export function readSessionMigrations(dir = SESSION_MIGRATIONS_DIR): MigrationFile[] {
  return readMigrations(dir, SESSION_MIGRATION_PLAN);
}

/** Applies what is not yet applied; a changed applied file is refused before anything runs. */
export function applySessionMigrations(
  connectionString: string,
  migrations: readonly MigrationFile[] = readSessionMigrations(),
): Promise<MigrationReport> {
  return applyMigrations(connectionString, SESSION_MIGRATION_PLAN, migrations);
}
