import "@/units/feedback-insights/boundary";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Pool, type PoolClient } from "pg";

/*
 * The record store's migration runner (infrastructure-specification "Schema changes"; cicd-pipeline
 * section 3). It applies `migrations/records/` in order, forward only, each file in its own
 * transaction, and keeps its own table `record_store.record_migrations`, apart from rules-access's.
 *
 * `0001_roles.sql` creates the roles and the schema, so it runs as the connecting administrative
 * login. Every later file, and the migrations table itself, run as the owner role `hbc_rec_owner`,
 * reached through SET ROLE (Q9). A file whose checksum changed after it was applied is refused.
 * Run only by the migration step, never by the app, the worker or the builder's machine.
 */

/** One numbered record-store migration file and its checksum. */
export interface RecordMigrationFile {
  readonly id: number;
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
}

/** What applying the record-store migrations did. */
export interface RecordMigrationReport {
  readonly applied: readonly string[];
  readonly alreadyApplied: readonly string[];
}

/** The record store's migration folder. */
export const RECORD_MIGRATIONS_DIR = path.join(process.cwd(), "migrations", "records");

/** Reads the numbered SQL files (`0001_name.sql`) in order; the numbers must run 1, 2, 3, ... */
export function readRecordMigrations(dir = RECORD_MIGRATIONS_DIR): RecordMigrationFile[] {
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
      throw new Error(`record migration numbers must be 1, 2, 3 in order (${m.name})`);
    }
  });
  if (migrations.length === 0 || migrations[0].name !== "0001_roles.sql") {
    throw new Error("the first record migration must be 0001_roles.sql");
  }
  return migrations;
}

const ENSURE_TABLE = `CREATE TABLE IF NOT EXISTS record_store.record_migrations (
  id integer PRIMARY KEY CHECK (id >= 1),
  name text NOT NULL,
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$')
)`;

async function recordedChecksums(client: PoolClient): Promise<Map<number, string>> {
  const exists = await client.query(
    "SELECT to_regclass('record_store.record_migrations') IS NOT NULL AS present",
  );
  if (exists.rows[0]?.present !== true) return new Map();
  const rows = await client.query(
    "SELECT id, checksum FROM record_store.record_migrations ORDER BY id",
  );
  return new Map(rows.rows.map((r) => [r.id as number, r.checksum as string]));
}

async function applyOne(client: PoolClient, migration: RecordMigrationFile): Promise<void> {
  await client.query("BEGIN");
  try {
    if (migration.id === 1) {
      await client.query(migration.sql);
      await client.query("SET LOCAL ROLE hbc_rec_owner");
      await client.query(ENSURE_TABLE);
    } else {
      await client.query("SET LOCAL ROLE hbc_rec_owner");
      await client.query(migration.sql);
    }
    await client.query(
      "INSERT INTO record_store.record_migrations (id, name, checksum) VALUES ($1, $2, $3)",
      [migration.id, migration.name, migration.checksum],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/**
 * Applies the record-store migrations that are not yet applied, in order. A changed file that was
 * already applied is refused before anything runs.
 */
export async function applyRecordMigrations(
  connectionString: string,
  migrations: readonly RecordMigrationFile[] = readRecordMigrations(),
): Promise<RecordMigrationReport> {
  const pool = new Pool({ connectionString, max: 1 });
  const applied: string[] = [];
  const already: string[] = [];
  try {
    const client = await pool.connect();
    try {
      const known = await recordedChecksums(client);
      for (const migration of migrations) {
        const checksum = known.get(migration.id);
        if (checksum !== undefined && checksum !== migration.checksum) {
          throw new Error(`record migration ${migration.name} changed after it was applied`);
        }
      }
      for (const migration of migrations) {
        if (known.has(migration.id)) {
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
