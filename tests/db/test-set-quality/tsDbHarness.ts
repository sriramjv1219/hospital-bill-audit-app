// The test-set store's database test harness (code-generation Step 8): a database of its own on the
// throwaway PostgreSQL container (`npm run test:db:up`), with `migrations/test-set/` applied from
// empty by the unit's own runner, dropped afterwards. Synthetic data only. Roles are cluster-wide,
// so tests that sign in as a role set a password made inside the run, on this throwaway server only.
import { Pool } from "pg";
import { newId } from "@/contracts/server/ids/newId";
import { adminUrl } from "../rules-access/dbHarness";
import { applyTestSetMigrations } from "@/units/test-set-quality/store/migrate";

export { adminUrl, describeDb } from "../rules-access/dbHarness";

/** The four function roles and the migration owner's login. */
export const TS_LOGINS = [
  "hbc_ts_app",
  "hbc_ts_job",
  "hbc_ts_export",
  "hbc_ts_render",
  "hbc_ts_migrator",
] as const;
/** A test-set login role. */
export type TsLogin = (typeof TS_LOGINS)[number];

/** A test-set database of its own. */
export interface TsTestDatabase {
  readonly url: string;
  readonly name: string;
  /** A pool as the throwaway server's superuser. */
  admin(): Pool;
  /** A pool signed in as one test-set login, with a password made for this run. */
  as(login: TsLogin, max?: number): Promise<Pool>;
  /** A connection string signed in as one login (for the unit's own role pools). */
  urlFor(login: TsLogin): Promise<string>;
  drop(): Promise<void>;
}

let counter = 0;

/** Creates a fresh database, applies the test-set migrations unless told not to, and returns it. */
export async function createTsTestDatabase(
  options: { migrate?: boolean } = {},
): Promise<TsTestDatabase> {
  const base = adminUrl();
  if (!base) throw new Error("no test database");
  counter += 1;
  const name = `hbc_ts_t_${process.pid}_${Date.now().toString(36)}_${counter}`;
  const creator = new Pool({ connectionString: base, max: 1 });
  await creator.query(`CREATE DATABASE ${name}`);
  await creator.end();
  const url = new URL(base);
  url.pathname = `/${name}`;
  if (options.migrate !== false) await applyTestSetMigrations(url.toString());
  const pools: Pool[] = [];
  const passwords = new Map<TsLogin, string>();
  const track = (pool: Pool) => {
    pools.push(pool);
    return pool;
  };
  const db: TsTestDatabase = {
    url: url.toString(),
    name,
    admin() {
      return track(new Pool({ connectionString: url.toString(), max: 2 }));
    },
    async urlFor(login) {
      let password = passwords.get(login);
      if (!password) {
        // 22 random URL-safe characters from the contracts ID maker, for this throwaway server.
        password = newId("JobId").slice("job_".length);
        const setter = new Pool({ connectionString: url.toString(), max: 1 });
        // The role names are a fixed list and the password is URL-safe, so neither needs quoting.
        await setter.query(`ALTER ROLE ${login} PASSWORD '${password}'`);
        await setter.end();
        passwords.set(login, password);
      }
      const roleUrl = new URL(url.toString());
      roleUrl.username = login;
      roleUrl.password = password;
      return roleUrl.toString();
    },
    async as(login, max = 1) {
      return track(new Pool({ connectionString: await db.urlFor(login), max }));
    },
    async drop() {
      await Promise.all(pools.map((p) => p.end().catch(() => undefined)));
      const dropper = new Pool({ connectionString: base, max: 1 });
      await dropper.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await dropper.end();
    },
  };
  return db;
}

/** The SQLSTATE of a failing query, or "ok". */
export async function sqlState(pool: Pool, sql: string, values: unknown[] = []): Promise<string> {
  try {
    await pool.query(sql, values);
    return "ok";
  } catch (error) {
    return (error as { code?: string }).code ?? "error";
  }
}
