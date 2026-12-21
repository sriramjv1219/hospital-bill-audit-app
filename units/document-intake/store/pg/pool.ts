import "server-only";
import { Pool, types, type PoolConfig } from "pg";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import type { IntakeProcess } from "@/units/document-intake/config";

/*
 * One small pool per process kind (performance-design section 1; scalability-design section 4;
 * infrastructure-specification "Per-role connection limit"). The connection string is handed in by
 * the role client from the configuration, never read here. Outside tests it must ask for verified
 * TLS, so a plain connection is refused (NFR7.1).
 */

/** Pool sizes per process: 5 per web process, 3 in the worker (scalability-design section 4). */
export const INTAKE_POOL_SIZES: Readonly<Record<IntakeProcess, number>> = { web: 5, worker: 3 };
/** Getting a connection waits at most 5 s (performance-design section 1). */
export const CONNECT_WAIT_MS = 5_000;
/** The client-side limit on one statement for route queries: 2 s (performance-design section 1). */
export const ROUTE_STATEMENT_MS = 2_000;
/** The client-side limit for the worker, matching its role's 5 s statement timeout. */
export const WORKER_STATEMENT_MS = 5_000;

const TIMESTAMPTZ_OID = 1184;
const INT8_OID = 20;
// Instants come back as milliseconds and bigint counts as numbers.
const typeParsers = {
  getTypeParser: (oid: number, format?: "text" | "binary") => {
    if (oid === TIMESTAMPTZ_OID) return (value: string) => new Date(value).getTime();
    if (oid === INT8_OID) return (value: string) => Number(value);
    return types.getTypeParser(oid, format as "text");
  },
};

/** A process's pool. */
export interface IntakePool {
  readonly process: IntakeProcess;
  readonly pool: Pool;
  /** The connection string, for the one listening connection of a web process. */
  readonly connectionString: string;
}

/** What a pool is built with. */
export interface IntakePoolOptions {
  readonly connectionString: string;
  /** Tests on the throwaway server may connect without TLS; nothing else may. */
  readonly allowPlainConnection?: boolean;
  readonly max?: number;
}

/** Builds the pool of one process kind, refusing a connection string without verified TLS (NFR7.1). */
export function createIntakePool(
  process: IntakeProcess,
  options: IntakePoolOptions,
): Result<IntakePool> {
  let url: URL;
  try {
    url = new URL(options.connectionString);
  } catch {
    return fail("VALIDATION_FAILED", `the ${process} connection string is not a URL`);
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    return fail("VALIDATION_FAILED", `the ${process} connection string is not PostgreSQL`);
  }
  if (!options.allowPlainConnection && url.searchParams.get("sslmode") !== "verify-full") {
    return fail("VALIDATION_FAILED", `the ${process} connection must use sslmode=verify-full`);
  }
  const config: PoolConfig = {
    connectionString: options.connectionString,
    max: options.max ?? INTAKE_POOL_SIZES[process],
    connectionTimeoutMillis: CONNECT_WAIT_MS,
    query_timeout: process === "web" ? ROUTE_STATEMENT_MS : WORKER_STATEMENT_MS,
    idleTimeoutMillis: 10 * 60 * 1000,
    maxLifetimeSeconds: 30 * 60,
    types: typeParsers,
  };
  const pool = new Pool(config);
  // An error on an idle connection must not end the process; the next call reconnects.
  pool.on("error", () => undefined);
  return ok({ process, pool, connectionString: options.connectionString });
}
