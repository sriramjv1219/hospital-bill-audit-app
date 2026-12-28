// session-privacy's database test harness (code-generation Step 14): a database of its own on the
// throwaway PostgreSQL container (`npm run test:db:up`), with `infra/session-privacy/bootstrap.sql`
// applied as the server's administrator, `migrations/session-privacy/` under session_privacy_migrate,
// then `migrations/session-feedback-insights/` under its own migration login, dropped afterwards.
// Synthetic data only. Roles are cluster-wide, so every login gets a password made inside this run,
// on this throwaway server only, never from a file (R-04).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { dropTestDatabase, quietPool } from "../dropTestDatabase";
import { adminUrl } from "../rules-access/dbHarness";
import { newId } from "@/contracts/server/ids/newId";
import {
  applyMigrations,
  readMigrations,
  type MigrationReport,
} from "@/contracts/server/store/migrate";
import { ownerMigrationPlan } from "@/contracts/server/store/ownerSchemaTemplate";
import {
  applySessionMigrations,
  SESSION_BOOTSTRAP_FILE,
} from "@/units/session-privacy/store/migrate";
import { createSessionPool, type SessionRole } from "@/units/session-privacy/store/pg/pool";
import { PgSessionStore } from "@/units/session-privacy/store/pg/pgStore";
import { armStatementGuard, VIA_POOLER } from "./statementGuard";

export { adminUrl, describeDb } from "../rules-access/dbHarness";

/** The first owner schema on the session server. */
export const OWNER_SCHEMA = "session_feedback_insights";
/** Its migration folder. */
export const OWNER_MIGRATIONS_DIR = path.join(
  process.cwd(),
  "migrations",
  "session-feedback-insights",
);
/** How its migrations are applied. */
export const OWNER_PLAN = ownerMigrationPlan(OWNER_SCHEMA, "session-feedback-insights");

/** Every login of the unit and of the first owner schema. */
export const SP_LOGINS = [
  "session_privacy_migrate",
  "session_privacy_app",
  "session_privacy_worker",
  "session_privacy_check",
  "session_feedback_insights_migrate",
  "session_feedback_insights_app",
  "session_feedback_insights_worker",
] as const;
/** A login of the harness. */
export type SpLogin = (typeof SP_LOGINS)[number];

/** The bootstrap file, as the platform administrator runs it. */
export const BOOTSTRAP_SQL = readFileSync(SESSION_BOOTSTRAP_FILE, "utf8");

/** A session-privacy database of its own. */
export interface SpTestDatabase {
  readonly url: string;
  readonly name: string;
  /** A pool as the throwaway server's superuser, on this database. */
  admin(): Pool;
  /** A pool signed in as one login. */
  as(login: SpLogin, max?: number): Promise<Pool>;
  /** A connection string signed in as one login. */
  urlFor(login: SpLogin): Promise<string>;
  /** Applies `migrations/session-privacy/` under session_privacy_migrate. */
  migrate(): Promise<MigrationReport>;
  /** Applies the owner migrations under the owner's migration login. */
  migrateOwner(): Promise<MigrationReport>;
  /** Runs SQL as the administrator. */
  runAsAdmin(sql: string): Promise<void>;
  /** A PostgreSQL session store on one runtime role's pool. */
  store(role: SessionRole, max?: number): Promise<PgSessionStore>;
  drop(): Promise<void>;
}

/** The throwaway pooler's address file (scripts/session-privacy/test-pooler.mjs). */
const POOLER_FILE = path.join(process.cwd(), ".session-privacy-test-pooler.json");

/**
 * The pooler pass (Step 39; R-17): with `SESSION_PRIVACY_TEST_VIA_POOLER=1` the role pools and
 * stores connect through the transaction-mode pooler, with the statement guard armed. Set-up, the
 * administrator and migrations stay direct, as they would in production.
 */
function throughPooler(connectionString: string): string {
  if (!VIA_POOLER) return connectionString;
  if (!existsSync(POOLER_FILE)) {
    throw new Error(
      "the pooler pass needs `node scripts/session-privacy/test-pooler.mjs up` first",
    );
  }
  const pooler = JSON.parse(readFileSync(POOLER_FILE, "utf8")) as { host: string; port: number };
  const url = new URL(connectionString);
  url.hostname = pooler.host;
  url.port = String(pooler.port);
  return url.toString();
}

function guarded<P extends Pool>(pool: P): P {
  return VIA_POOLER ? armStatementGuard(pool) : pool;
}

const passwords = new Map<SpLogin, Promise<string>>();
let counter = 0;

/** Creates a fresh database with the bootstrap applied, and both migration sets unless told not to. */
export async function createSpTestDatabase(
  options: { migrate?: boolean; owner?: boolean } = {},
): Promise<SpTestDatabase> {
  const base = adminUrl();
  if (!base) throw new Error("no test database");
  counter += 1;
  const name = `hbc_sp_t_${process.pid}_${Date.now().toString(36)}_${counter}`;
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
  const db: SpTestDatabase = {
    url: url.toString(),
    name,
    admin() {
      return track(new Pool({ connectionString: url.toString(), max: 2 }));
    },
    async urlFor(login) {
      // One password per login, set once even when several stores are made at the same time
      // (concurrent ALTER ROLE on one role fails with "tuple concurrently updated").
      let setting = passwords.get(login);
      if (!setting) {
        // 22 random URL-safe characters from the contracts ID maker, for this throwaway server.
        const made = newId("JobId").slice("job_".length);
        // The role names are a fixed list and the password is URL-safe, so neither needs quoting.
        setting = runAsAdmin(`ALTER ROLE ${login} PASSWORD '${made}'`).then(() => made);
        setting.catch(() => passwords.delete(login));
        passwords.set(login, setting);
      }
      const password = await setting;
      const roleUrl = new URL(url.toString());
      roleUrl.username = login;
      roleUrl.password = password;
      return roleUrl.toString();
    },
    async as(login, max = 1) {
      const connectionString = throughPooler(await db.urlFor(login));
      return guarded(track(new Pool({ connectionString, max })));
    },
    async migrate() {
      return applySessionMigrations(await db.urlFor("session_privacy_migrate"));
    },
    async migrateOwner() {
      return applyMigrations(
        await db.urlFor("session_feedback_insights_migrate"),
        OWNER_PLAN,
        readMigrations(OWNER_MIGRATIONS_DIR, OWNER_PLAN),
      );
    },
    runAsAdmin,
    async store(role, max) {
      const made = createSessionPool(role, {
        connectionString: throughPooler(await db.urlFor(role)),
        max,
        allowPlainConnection: true,
        // The throwaway server is shared with the test run itself; the 50 ms wait is for production.
        connectWaitMs: 5_000,
      });
      if (!made.ok) throw new Error(made.error.reason);
      guarded(track(made.value.pool));
      return new PgSessionStore({ pool: made.value });
    },
    async drop() {
      await dropTestDatabase(base, name, pools);
    },
  };
  if (options.migrate !== false) {
    await db.migrate();
    if (options.owner !== false) await db.migrateOwner();
  }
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
