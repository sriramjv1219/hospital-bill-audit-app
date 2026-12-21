// document-intake's database test harness (code-generation Step 8): a database of its own on the
// throwaway PostgreSQL container (`npm run test:db:up`), with `infra/document-intake/roles.sql`
// applied as the server's administrator and `migrations/document-intake/` applied from empty under
// the di_migrate login, dropped afterwards. Synthetic data only. Roles are cluster-wide, so the
// logins get passwords made inside this run, on this throwaway server only.
import { readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { dropTestDatabase, quietPool } from "../dropTestDatabase";
import { newId } from "@/contracts/server/ids/newId";
import { adminUrl } from "../rules-access/dbHarness";
import { applyIntakeMigrations } from "@/units/document-intake/store/migrate";

export { adminUrl, describeDb } from "../rules-access/dbHarness";

/** The three logins of the unit. */
export const DI_LOGINS = ["di_web", "di_worker", "di_migrate"] as const;
/** A document-intake login. */
export type DiLogin = (typeof DI_LOGINS)[number];

/** The roles file, as the platform administrator runs it. */
export const ROLES_SQL = readFileSync(
  path.join(process.cwd(), "infra", "document-intake", "roles.sql"),
  "utf8",
);

/** A document-intake database of its own. */
export interface DiTestDatabase {
  readonly url: string;
  readonly name: string;
  /** A pool as the throwaway server's superuser, on this database. */
  admin(): Pool;
  /** A pool signed in as one login. */
  as(login: DiLogin, max?: number): Promise<Pool>;
  /** A connection string signed in as one login. */
  urlFor(login: DiLogin): Promise<string>;
  /** Applies the migrations under di_migrate. */
  migrate(): ReturnType<typeof applyIntakeMigrations>;
  drop(): Promise<void>;
}

const passwords = new Map<DiLogin, string>();
let counter = 0;

/** Creates a fresh database with the roles applied, and the migrations unless told not to. */
export async function createDiTestDatabase(
  options: { migrate?: boolean } = {},
): Promise<DiTestDatabase> {
  const base = adminUrl();
  if (!base) throw new Error("no test database");
  counter += 1;
  const name = `hbc_di_t_${process.pid}_${Date.now().toString(36)}_${counter}`;
  const creator = new Pool({ connectionString: base, max: 1 });
  await creator.query(`CREATE DATABASE ${name}`);
  await creator.end();
  const url = new URL(base);
  url.pathname = `/${name}`;
  const roles = new Pool({ connectionString: url.toString(), max: 1 });
  await roles.query(ROLES_SQL);
  await roles.end();
  const pools: Pool[] = [];
  const track = (pool: Pool) => {
    pools.push(quietPool(pool));
    return pool;
  };
  const db: DiTestDatabase = {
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
    async migrate() {
      return applyIntakeMigrations(await db.urlFor("di_migrate"));
    },
    async drop() {
      await dropTestDatabase(base, name, pools);
    },
  };
  if (options.migrate !== false) await db.migrate();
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
