// The database test harness (plan Step 2; Q2 A): a real PostgreSQL in a throwaway Docker container
// (`npm run test:db:up`). Every test file makes its own database, applies the migrations from empty
// and drops it afterwards, so nothing here can touch data anyone cares about. When Docker is not
// available the suites skip with a clear message locally and FAIL in CI (a required check that skips
// would hide a missing database).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { applyMigrations } from "@/units/rules-access/store/migrate";

const FILE = path.join(process.cwd(), ".rules-access-test-db.json");

/** The admin connection string: the environment first, then the file `test-db.mjs up` wrote. */
export function adminUrl(): string | undefined {
  if (process.env.RULES_ACCESS_TEST_DATABASE_URL) return process.env.RULES_ACCESS_TEST_DATABASE_URL;
  if (existsSync(FILE)) return (JSON.parse(readFileSync(FILE, "utf8")) as { url: string }).url;
  return undefined;
}

const CI = process.env.CI === "true" || process.env.CI === "1";

/** `describe` that runs only with a database: skipped locally without one, failing in CI. */
export function describeDb(name: string, body: () => void): void {
  if (adminUrl()) {
    describe(name, body);
  } else if (CI) {
    describe(name, () => {
      it("needs the throwaway PostgreSQL (run `npm run test:db:up`)", () => {
        throw new Error(
          "the database tests need the throwaway PostgreSQL; Docker is not available in CI",
        );
      });
    });
  } else {
    describe.skip(
      `${name} (skipped: no throwaway database; start Docker and run npm run test:db:up)`,
      body,
    );
  }
}

/** A database of its own, with every migration applied. */
export interface TestDatabase {
  readonly url: string;
  readonly name: string;
  /** A pool as the superuser of the throwaway server. */
  pool(): Pool;
  drop(): Promise<void>;
}

let counter = 0;

/** Creates a fresh database named for this run, applies the migrations to it and returns it. */
export async function createTestDatabase(
  options: { migrate?: boolean } = {},
): Promise<TestDatabase> {
  const base = adminUrl();
  if (!base) throw new Error("no test database");
  counter += 1;
  const name = `hbc_t_${process.pid}_${Date.now().toString(36)}_${counter}`;
  const admin = new Pool({ connectionString: base, max: 1 });
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(base);
  url.pathname = `/${name}`;
  const pools: Pool[] = [];
  if (options.migrate !== false) await applyMigrations(url.toString());
  return {
    url: url.toString(),
    name,
    pool() {
      const pool = new Pool({ connectionString: url.toString(), max: 4 });
      pools.push(pool);
      return pool;
    },
    async drop() {
      await Promise.all(pools.map((p) => p.end().catch(() => undefined)));
      const dropper = new Pool({ connectionString: base, max: 1 });
      await dropper.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await dropper.end();
    },
  };
}
