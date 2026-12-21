import "server-only";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Pool, type PoolClient } from "pg";

/*
 * The shared forward-only migration runner (document-intake code-generation Q7, Step 7),
 * generalised from test-set-quality's runner, which now calls it with the same behaviour. It
 * applies one unit's numbered SQL files in order, each file and its migrations-table record in one
 * transaction, and keeps each unit's migrations table apart. Every file runs as the unit's owner
 * role through `SET LOCAL ROLE`, except that a unit may run its first file as the connecting
 * administrative login (test-set-quality's `0001_roles.sql` creates its roles). A file whose
 * checksum changed after it was applied is refused before anything runs. A failing file rolls back
 * whole and stops the run, so the schema is exactly as it was before that file. Run only by a
 * migration step, never by the app or the worker.
 */

/** One numbered migration file and its checksum. */
export interface MigrationFile {
  readonly id: number;
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

/** What applying the migrations did. */
export interface MigrationReport {
  readonly applied: readonly string[];
  readonly alreadyApplied: readonly string[];
}

/** How one unit's migrations are applied. */
export interface MigrationPlan {
  /** Used in error messages, such as `test-set` or `document-intake`. */
  readonly label: string;
  /** The migrations table, schema-qualified, such as `document_intake.di_schema_migrations`. */
  readonly table: string;
  /** The role every file runs as (`SET LOCAL ROLE`). */
  readonly ownerRole: string;
  /** The name the first file must have. */
  readonly firstFile: string;
  /** True when the first file runs as the connecting login, before the role is set. */
  readonly firstFileAsLogin: boolean;
  /**
   * True when the recorded checksums are read as the owner role, for a migration login that holds
   * the owner's rights only through SET ROLE (document-intake's `di_migrate`). False reads them as
   * the connecting login, as test-set-quality's administrative login always has.
   */
  readonly readAsOwner?: boolean;
}

const QUALIFIED = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;
const ROLE = /^[a-z_][a-z0-9_]*$/;

function checkPlan(plan: MigrationPlan): void {
  if (!QUALIFIED.test(plan.table)) throw new Error("migrations table must be schema.table");
  if (!ROLE.test(plan.ownerRole)) throw new Error("owner role is not a plain name");
}

/** Reads the numbered SQL files (`0001_name.sql`) in order; the numbers must run 1, 2, 3, ... */
export function readMigrations(
  dir: string,
  plan: Pick<MigrationPlan, "label" | "firstFile">,
): MigrationFile[] {
  const files = readdirSync(dir)
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  const migrations = files.map((name) => {
    const sql = readFileSync(path.join(dir, name), "utf8");
    return {
      id: Number(name.slice(0, 4)),
      name,
      sql,
      checksum: createHash("sha256").update(sql, "utf8").digest("hex"),
    };
  });
  migrations.forEach((m, index) => {
    if (m.id !== index + 1) {
      throw new Error(`${plan.label} migration numbers must be 1, 2, 3 in order (${m.name})`);
    }
  });
  if (migrations.length === 0 || migrations[0].name !== plan.firstFile) {
    throw new Error(`the first ${plan.label} migration must be ${plan.firstFile}`);
  }
  return migrations;
}

function ensureTable(table: string): string {
  return `CREATE TABLE IF NOT EXISTS ${table} (
  id integer PRIMARY KEY CHECK (id >= 1),
  name text NOT NULL,
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$')
)`;
}

/**
 * The checksums already recorded. With `readAsOwner` they are read as the owner role: a migration
 * login reaches the owner's rights only through SET ROLE, never by inheriting them. Before the owner role exists (a unit
 * whose first file makes its roles) nothing can have been applied.
 */
async function recordedChecksums(
  client: PoolClient,
  plan: MigrationPlan,
): Promise<Map<number, string>> {
  if (!plan.readAsOwner) {
    // The table name is checked against QUALIFIED by checkPlan before any statement runs.
    const exists = await client.query(`SELECT to_regclass('${plan.table}') IS NOT NULL AS present`);
    if (exists.rows[0]?.present !== true) return new Map();
    const rows = await client.query(`SELECT id, checksum FROM ${plan.table} ORDER BY id`);
    return new Map(rows.rows.map((r) => [r.id as number, r.checksum as string]));
  }
  const canSet = await client.query(
    `SELECT r.oid IS NOT NULL AND pg_has_role(current_user, r.oid, 'MEMBER') AS ok
     FROM (SELECT (SELECT oid FROM pg_roles WHERE rolname = $1) AS oid) r`,
    [plan.ownerRole],
  );
  if (canSet.rows[0]?.ok !== true) return new Map();
  await client.query("BEGIN");
  try {
    await client.query(`SET LOCAL ROLE ${plan.ownerRole}`);
    const exists = await client.query("SELECT to_regclass($1) IS NOT NULL AS present", [
      plan.table,
    ]);
    const rows =
      exists.rows[0]?.present === true
        ? (await client.query(`SELECT id, checksum FROM ${plan.table} ORDER BY id`)).rows
        : [];
    await client.query("COMMIT");
    return new Map(rows.map((r) => [r.id as number, r.checksum as string]));
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function applyOne(
  client: PoolClient,
  plan: MigrationPlan,
  migration: MigrationFile,
): Promise<void> {
  await client.query("BEGIN");
  try {
    if (migration.id === 1 && plan.firstFileAsLogin) {
      await client.query(migration.sql);
      await client.query(`SET LOCAL ROLE ${plan.ownerRole}`);
    } else {
      await client.query(`SET LOCAL ROLE ${plan.ownerRole}`);
      await client.query(migration.sql);
    }
    if (migration.id === 1) await client.query(ensureTable(plan.table));
    await client.query(`INSERT INTO ${plan.table} (id, name, checksum) VALUES ($1, $2, $3)`, [
      migration.id,
      migration.name,
      migration.checksum,
    ]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/**
 * Applies the migrations that are not yet applied, in order. A changed file that was already
 * applied is refused before anything runs; a failing file is rolled back and thrown.
 */
export async function applyMigrations(
  connectionString: string,
  plan: MigrationPlan,
  migrations: readonly MigrationFile[],
): Promise<MigrationReport> {
  checkPlan(plan);
  const pool = new Pool({ connectionString, max: 1 });
  const applied: string[] = [];
  const already: string[] = [];
  try {
    const client = await pool.connect();
    try {
      const known = await recordedChecksums(client, plan);
      for (const migration of migrations) {
        const checksum = known.get(migration.id);
        if (checksum !== undefined && checksum !== migration.checksum) {
          throw new Error(`${plan.label} migration ${migration.name} changed after it was applied`);
        }
      }
      for (const migration of migrations) {
        if (known.has(migration.id)) {
          already.push(migration.name);
          continue;
        }
        await applyOne(client, plan, migration);
        applied.push(migration.name);
      }
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
  return { applied, alreadyApplied: already };
}
