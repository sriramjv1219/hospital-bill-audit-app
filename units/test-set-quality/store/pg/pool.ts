import "server-only";
import { Pool, types, type PoolConfig } from "pg";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import type { TestSetRole } from "@/units/test-set-quality/config";

/*
 * One small pool per test-set role (performance-design section 1; infrastructure-specification
 * "Test-set database settings"; security-design sections 1 and 10). Each role's connection string is
 * handed in by its role client from the configuration (`config.ts`), never read here from a file.
 * Outside tests the string must ask for verified TLS, so a plain connection is refused (NFR7.1).
 */

/** Pool sizes per process (infrastructure-specification "Per-role connection limit"). */
export const TEST_SET_POOL_SIZES: Readonly<Record<TestSetRole, number>> = {
  app: 5,
  job: 2,
  export: 1,
  render: 1,
};

/** The client-side call limit per role, matching the role's server `statement_timeout`. */
export const ROLE_QUERY_TIMEOUT_MS: Readonly<Record<TestSetRole, number>> = {
  app: 5_000,
  job: 5_000,
  export: 15_000,
  render: 5_000,
};

/** Getting a connection waits at most 1 s, inside the 5 s call limit. */
export const CONNECTION_WAIT_MS = 1_000;

// Instants come back as ISO strings, calendar dates as `YYYY-MM-DD` text and bigint counts as
// numbers, so rows match the strict record schemas without a time-zone round trip.
const TIMESTAMPTZ_OID = 1184;
const DATE_OID = 1082;
const INT8_OID = 20;
const typeParsers = {
  getTypeParser: (oid: number, format?: "text" | "binary") => {
    if (oid === TIMESTAMPTZ_OID) return (value: string) => new Date(value).toISOString();
    if (oid === DATE_OID) return (value: string) => value;
    if (oid === INT8_OID) return (value: string) => Number(value);
    return types.getTypeParser(oid, format as "text");
  },
};

/** A role pool: the pg pool and the role it signs in as. */
export interface TestSetPool {
  readonly role: TestSetRole;
  readonly pool: Pool;
}

/** What a role pool is built with. */
export interface TestSetPoolOptions {
  readonly connectionString: string;
  /** Tests on the throwaway server may connect without TLS; nothing else may. */
  readonly allowPlainConnection?: boolean;
  readonly max?: number;
}

/** Builds the pool of one role, refusing a connection string without verified TLS (NFR7.1). */
export function createTestSetPool(
  role: TestSetRole,
  options: TestSetPoolOptions,
): Result<TestSetPool> {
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
  const config: PoolConfig = {
    connectionString: options.connectionString,
    max: options.max ?? TEST_SET_POOL_SIZES[role],
    connectionTimeoutMillis: CONNECTION_WAIT_MS,
    query_timeout: ROLE_QUERY_TIMEOUT_MS[role],
    idleTimeoutMillis: 10 * 60 * 1000,
    maxLifetimeSeconds: 30 * 60,
    types: typeParsers,
  };
  const pool = new Pool(config);
  // A pool error on an idle connection must not end the process; the next call reconnects.
  pool.on("error", () => undefined);
  return ok({ role, pool });
}
