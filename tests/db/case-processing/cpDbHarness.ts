// case-processing's database test harness (code-generation Step 12): a database of its own on the
// throwaway PostgreSQL container (`npm run test:db:up`), with `infra/case-processing/bootstrap.sql`
// applied as the server's administrator and `migrations/case-processing/` applied under the
// cp_migrate login, dropped afterwards. Synthetic data only. Roles are cluster-wide, so the logins
// get passwords made inside this run, on this throwaway server only, never from a file.
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { dropTestDatabase, quietPool } from "../dropTestDatabase";
import { newId } from "@/contracts/server/ids/newId";
import { adminUrl } from "../rules-access/dbHarness";
import {
  applyProcessingMigrations,
  PROCESSING_BOOTSTRAP_FILE,
} from "@/units/case-processing/store/migrate";

export { adminUrl, describeDb } from "../rules-access/dbHarness";

/** The three logins of the unit. */
export const CP_LOGINS = ["cp_operations", "cp_job", "cp_migrate"] as const;
/** A case-processing login. */
export type CpLogin = (typeof CP_LOGINS)[number];

/** The bootstrap file, as the platform administrator runs it. */
export const BOOTSTRAP_SQL = readFileSync(PROCESSING_BOOTSTRAP_FILE, "utf8");

/** A case-processing database of its own. */
export interface CpTestDatabase {
  readonly url: string;
  readonly name: string;
  /** A pool as the throwaway server's superuser, on this database. */
  admin(): Pool;
  /** A pool signed in as one login. */
  as(login: CpLogin, max?: number): Promise<Pool>;
  /** A connection string signed in as one login. */
  urlFor(login: CpLogin): Promise<string>;
  /** Applies the migrations under cp_migrate. */
  migrate(): ReturnType<typeof applyProcessingMigrations>;
  /** Runs the bootstrap again as the administrator. */
  bootstrap(): Promise<void>;
  drop(): Promise<void>;
}

const passwords = new Map<CpLogin, string>();
let counter = 0;

/** Creates a fresh database with the bootstrap applied, and the migrations unless told not to. */
export async function createCpTestDatabase(
  options: { migrate?: boolean } = {},
): Promise<CpTestDatabase> {
  const base = adminUrl();
  if (!base) throw new Error("no test database");
  counter += 1;
  const name = `hbc_cp_t_${process.pid}_${Date.now().toString(36)}_${counter}`;
  const creator = new Pool({ connectionString: base, max: 1 });
  await creator.query(`CREATE DATABASE ${name}`);
  await creator.end();
  const url = new URL(base);
  url.pathname = `/${name}`;
  const runAsAdmin = async (sql: string) => {
    const pool = new Pool({ connectionString: url.toString(), max: 1 });
    try {
      await pool.query(sql);
    } finally {
      await pool.end();
    }
  };
  await runAsAdmin(BOOTSTRAP_SQL);
  const pools: Pool[] = [];
  const track = (pool: Pool) => {
    pools.push(quietPool(pool));
    return pool;
  };
  const db: CpTestDatabase = {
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
        // The role names are a fixed list and the password is URL-safe, so neither needs quoting.
        await runAsAdmin(`ALTER ROLE ${login} PASSWORD '${password}'`);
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
      return applyProcessingMigrations(await db.urlFor("cp_migrate"));
    },
    bootstrap() {
      return runAsAdmin(BOOTSTRAP_SQL);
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

/** A synthetic ID of the given prefix with a fixed fill character. */
export function syntheticId(prefix: string, fill: string): string {
  return `${prefix}_${fill.repeat(22)}`;
}

/** Five pending steps, as a new job starts. */
export const PENDING_STEPS = JSON.stringify(
  ["read", "bill-model", "checks", "findings", "report"].map((step) => ({
    step,
    state: "pending",
  })),
);
