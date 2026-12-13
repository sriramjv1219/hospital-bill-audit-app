// The record store's database test harness (plan Steps 5 and 22): a database of its own on the
// throwaway PostgreSQL container (`npm run test:db:up`), with the `migrations/records/` sequence
// applied from empty, dropped afterwards. Synthetic data only. Roles are cluster-wide, so tests
// that sign in as a role set a password made inside the run, on this throwaway server only.
import { Pool } from "pg";
import { newId } from "@/contracts/server/ids/newId";
import { adminUrl } from "../rules-access/dbHarness";
import { applyRecordMigrations } from "@/units/feedback-insights/store/migrate";

export { adminUrl, describeDb } from "../rules-access/dbHarness";

/** The four function roles and the migration owner's login. */
export const RECORD_LOGINS = [
  "hbc_rec_writer",
  "hbc_rec_reader",
  "hbc_rec_total",
  "hbc_rec_deletion",
  "hbc_rec_migrator",
] as const;
/** A record-store login role. */
export type RecordLogin = (typeof RECORD_LOGINS)[number];

/** A record-store database of its own. */
export interface RecordTestDatabase {
  readonly url: string;
  readonly name: string;
  /** A pool as the throwaway server's superuser. */
  admin(): Pool;
  /** A pool signed in as one record-store login, with a password made for this run. */
  as(login: RecordLogin, max?: number): Promise<Pool>;
  /** A connection string signed in as one record-store login (for the unit's own role pools). */
  urlFor(login: RecordLogin): Promise<string>;
  drop(): Promise<void>;
}

let counter = 0;

/** Creates a fresh database, applies the record migrations unless told not to, and returns it. */
export async function createRecordTestDatabase(
  options: { migrate?: boolean } = {},
): Promise<RecordTestDatabase> {
  const base = adminUrl();
  if (!base) throw new Error("no test database");
  counter += 1;
  const name = `hbc_rec_t_${process.pid}_${Date.now().toString(36)}_${counter}`;
  const creator = new Pool({ connectionString: base, max: 1 });
  await creator.query(`CREATE DATABASE ${name}`);
  await creator.end();
  const url = new URL(base);
  url.pathname = `/${name}`;
  if (options.migrate !== false) await applyRecordMigrations(url.toString());
  const pools: Pool[] = [];
  const passwords = new Map<RecordLogin, string>();
  const track = (pool: Pool) => {
    pools.push(pool);
    return pool;
  };
  const db: RecordTestDatabase = {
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
