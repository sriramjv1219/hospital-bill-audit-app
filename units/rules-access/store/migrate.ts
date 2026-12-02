import "server-only";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Pool, type PoolClient } from "pg";

/** One numbered migration file and its checksum. */
export interface MigrationFile {
  readonly id: number;
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

/** What applying migrations did. */
export interface MigrationReport {
  readonly applied: readonly string[];
  readonly alreadyApplied: readonly string[];
}

/** Reads the numbered SQL files (`0001_name.sql`) in order; the number is the id (cicd-pipeline section 3). */
export function readMigrations(dir = path.join(process.cwd(), "migrations")): MigrationFile[] {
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
    if (m.id !== index + 1)
      throw new Error(`migration numbers must be 1, 2, 3 in order (${m.name})`);
  });
  return migrations;
}

const ENSURE_TABLE = `CREATE TABLE IF NOT EXISTS schema_migrations (
  id integer PRIMARY KEY CHECK (id >= 1),
  name text NOT NULL,
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
  applied_at timestamptz NOT NULL DEFAULT now()
)`;

/**
 * Applies the forward-only SQL migrations in order, each in its own transaction, and records each
 * file's checksum. A file that was already applied and has since changed is refused (the changed
 * checksum is the point of the table). Run by the deployment step under the migration owner's
 * credential, never by the app, the worker or the builder's machine on a deployed schema.
 */
export async function applyMigrations(
  connectionString: string,
  migrations: readonly MigrationFile[] = readMigrations(),
): Promise<MigrationReport> {
  const pool = new Pool({ connectionString, max: 1 });
  const applied: string[] = [];
  const already: string[] = [];
  try {
    const client = await pool.connect();
    try {
      await client.query(ENSURE_TABLE);
      const recorded = await client.query("SELECT id, checksum FROM schema_migrations ORDER BY id");
      const byId = new Map(recorded.rows.map((r) => [r.id as number, r.checksum as string]));
      for (const migration of migrations) {
        const known = byId.get(migration.id);
        if (known !== undefined) {
          if (known !== migration.checksum) {
            throw new Error(`migration ${migration.name} changed after it was applied`);
          }
          already.push(migration.name);
          continue;
        }
        await applyOne(client, migration);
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

async function applyOne(client: PoolClient, migration: MigrationFile): Promise<void> {
  await client.query("BEGIN");
  try {
    // Recorded first, as the connecting role: a file may end by switching to the migration owner
    // (`SET LOCAL ROLE`), which stays in force until the transaction ends. Both are one transaction,
    // so a failing file leaves no record.
    await client.query("INSERT INTO schema_migrations (id, name, checksum) VALUES ($1, $2, $3)", [
      migration.id,
      migration.name,
      migration.checksum,
    ]);
    await client.query(migration.sql);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
