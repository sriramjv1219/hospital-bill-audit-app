import "@/units/session-privacy/boundary";
import { Pool, types, type PoolConfig } from "pg";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";

/*
 * The session-privacy connection pools (performance-design section 2; scalability-design section 6;
 * infrastructure-specification "Credentials per process" and "Connection total"; code-generation
 * Step 11). One pool per role per process: `session_privacy_app` (5 per app process) and
 * `session_privacy_worker` (12 in the worker: the sweep's 10 slots plus the marking pass and the
 * counters). The connection string is handed in by the role client from the configuration, never
 * read here. Outside tests it must ask for verified TLS, so a plain connection is refused (NFR7.1).
 * Getting a connection waits at most 50 ms, then the call answers STORE_UNAVAILABLE (NFR1.5).
 */

/** The two runtime roles. */
export type SessionRole = "session_privacy_app" | "session_privacy_worker";

/** Pool sizes per role (performance-design section 2). */
export const SESSION_POOL_SIZES: Readonly<Record<SessionRole, number>> = {
  session_privacy_app: 5,
  session_privacy_worker: 12,
};
/** Getting a connection waits at most 50 ms. */
export const SESSION_CONNECT_WAIT_MS = 50;

const TIMESTAMPTZ_OID = 1184;
const INT8_OID = 20;
// Instants come back as milliseconds and bigint counts and tokens as numbers.
const typeParsers = {
  getTypeParser: (oid: number, format?: "text" | "binary") => {
    if (oid === TIMESTAMPTZ_OID) return (value: string) => new Date(value).getTime();
    if (oid === INT8_OID) return (value: string) => Number(value);
    return types.getTypeParser(oid, format as "text");
  },
};

/** One role's pool in one process. */
export interface SessionPool {
  readonly role: SessionRole;
  readonly pool: Pool;
}

/** What a pool is built with. */
export interface SessionPoolOptions {
  readonly connectionString: string;
  /** Defaults to the role's size; never more. */
  readonly max?: number;
  /** Tests on the throwaway server may connect without TLS; nothing else may. */
  readonly allowPlainConnection?: boolean;
  /** Tests may wait longer for a connection on a busy throwaway server. */
  readonly connectWaitMs?: number;
}

/** Builds one role's pool, refusing a connection string without verified TLS (NFR7.1). */
export function createSessionPool(
  role: SessionRole,
  options: SessionPoolOptions,
): Result<SessionPool> {
  let url: URL;
  try {
    url = new URL(options.connectionString);
  } catch {
    return fail("VALIDATION_FAILED", `the ${role} connection string is not a URL`);
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    return fail("VALIDATION_FAILED", `the ${role} connection string is not PostgreSQL`);
  }
  if (!options.allowPlainConnection && url.searchParams.get("sslmode") !== "verify-full") {
    return fail("VALIDATION_FAILED", `the ${role} connection must use sslmode=verify-full`);
  }
  const size = SESSION_POOL_SIZES[role];
  const max = options.max ?? size;
  if (!Number.isInteger(max) || max < 1 || max > size) {
    return fail("VALIDATION_FAILED", `the ${role} pool size is outside 1 to ${size}`);
  }
  const config: PoolConfig = {
    connectionString: options.connectionString,
    max,
    connectionTimeoutMillis: options.connectWaitMs ?? SESSION_CONNECT_WAIT_MS,
    idleTimeoutMillis: 10 * 60 * 1000,
    maxLifetimeSeconds: 30 * 60,
    types: typeParsers,
  };
  const pool = new Pool(config);
  // An error on an idle connection must not end the process; the next call reconnects.
  pool.on("error", () => undefined);
  return ok({ role, pool });
}
