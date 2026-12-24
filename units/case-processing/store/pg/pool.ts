import "server-only";
import { Pool, types, type PoolConfig } from "pg";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import type { ProcessKind } from "@/units/case-processing/config";

/*
 * The case-processing connection pools (performance-design section 4; infrastructure-specification
 * "Credentials per process" and "Per-role connection limit"; code-generation Step 13). One pool per
 * role per process: `cp_operations` (3 per app process, 4 in the worker) and `cp_job` (6, the
 * worker only). The connection string is handed in by the role client from the configuration,
 * never read here. Outside tests it must ask for verified TLS, so a plain connection is refused
 * (NFR7.1). Getting a connection waits at most 5 s and one statement runs at most 5 s.
 */

/** The two data roles. */
export type ProcessingRole = "cp_operations" | "cp_job";

/** `cp_operations` pool size per process kind (performance-design section 4). */
export const OPERATIONS_POOL_SIZES: Readonly<Record<ProcessKind, number>> = { app: 3, worker: 4 };
/** `cp_job` pool size in the worker (performance-design section 4). */
export const JOB_POOL_SIZE = 6;
/** Getting a connection waits at most 5 s. */
export const CONNECT_WAIT_MS = 5_000;
/** The client-side limit on one statement, matching the roles' 5 s statement timeout. */
export const STATEMENT_LIMIT_MS = 5_000;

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
export interface ProcessingPool {
  readonly role: ProcessingRole;
  readonly pool: Pool;
}

/** What a pool is built with. */
export interface ProcessingPoolOptions {
  readonly connectionString: string;
  readonly max: number;
  /** Tests on the throwaway server may connect without TLS; nothing else may. */
  readonly allowPlainConnection?: boolean;
}

/** Builds one role's pool, refusing a connection string without verified TLS (NFR7.1). */
export function createProcessingPool(
  role: ProcessingRole,
  options: ProcessingPoolOptions,
): Result<ProcessingPool> {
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
  if (!Number.isInteger(options.max) || options.max < 1 || options.max > JOB_POOL_SIZE) {
    return fail("VALIDATION_FAILED", `the ${role} pool size is outside 1 to ${JOB_POOL_SIZE}`);
  }
  const config: PoolConfig = {
    connectionString: options.connectionString,
    max: options.max,
    connectionTimeoutMillis: CONNECT_WAIT_MS,
    query_timeout: STATEMENT_LIMIT_MS,
    idleTimeoutMillis: 10 * 60 * 1000,
    maxLifetimeSeconds: 30 * 60,
    types: typeParsers,
  };
  const pool = new Pool(config);
  // An error on an idle connection must not end the process; the next call reconnects.
  pool.on("error", () => undefined);
  return ok({ role, pool });
}
