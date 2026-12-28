import "@/units/feedback-insights/boundary";
import { Pool, types, type PoolConfig } from "pg";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  readBuildProfile,
  type BuildProfile,
  type ConfigEnv,
} from "@/contracts/server/config/runtimeConfig";
import { clockOutOfBounds, invalidArgument } from "@/units/feedback-insights/store/recordStore";

/*
 * One small pool per record-store role (performance-design section 5; security-design sections 2
 * and 5; TS-2). Each role's credential comes from its own environment variable, filled from the
 * platform's secret store; none is ever in a file in the repository (NFR7.7).
 */

/** The four role clients. */
export type RecordRole = "writer" | "reader" | "deletion" | "total";

/** The environment variable that holds each role's connection string. */
export const RECORD_ROLE_ENV: Readonly<Record<RecordRole, string>> = Object.freeze({
  writer: "RECORD_STORE_WRITER_DATABASE_URL",
  reader: "RECORD_STORE_READER_DATABASE_URL",
  deletion: "RECORD_STORE_DELETION_DATABASE_URL",
  total: "RECORD_STORE_TOTAL_DATABASE_URL",
});

/** The client time limit per role: 5 s, or 15 s for the reader (NFR1.2, CN-34). */
export const ROLE_QUERY_TIMEOUT_MS: Readonly<Record<RecordRole, number>> = Object.freeze({
  writer: 5_000,
  reader: 15_000,
  deletion: 5_000,
  total: 5_000,
});

/** Pool sizes per process and role (performance-design section 5). */
export const RECORD_POOL_SIZES = Object.freeze({
  webWriter: 5,
  webReader: 2,
  workerWriter: 2,
  workerDeletion: 2,
  total: 1,
});

/** Getting a connection waits at most 1 s, inside the 5 s call limit. */
export const CONNECTION_WAIT_MS = 1_000;
/** Idle connections close after 10 minutes. */
export const IDLE_CLOSE_MS = 10 * 60 * 1000;
/** Connections are replaced after 30 minutes. */
export const MAX_LIFETIME_SECONDS = 30 * 60;

// Instants come back as ISO strings and bigint counts as numbers (every count fits a double).
const TIMESTAMPTZ_OID = 1184;
const INT8_OID = 20;
const typeParsers = {
  getTypeParser: (oid: number, format?: "text" | "binary") => {
    if (oid === TIMESTAMPTZ_OID) return (value: string) => new Date(value).toISOString();
    if (oid === INT8_OID) return (value: string) => Number(value);
    return types.getTypeParser(oid, format as "text");
  },
};

/** What a role pool is built with. */
export interface RecordPoolOptions {
  readonly max: number;
  /** The connection string; read from the role's environment variable when absent. */
  readonly connectionString?: string;
  readonly env?: ConfigEnv;
  /** The build profile; only `test` may connect without verified TLS. */
  readonly profile?: BuildProfile;
}

/**
 * The checked pool settings for one role. Outside the `test` profile the connection string must
 * ask for `sslmode=verify-full`, so a plain or unverified connection is refused (NFR7.1).
 */
export function recordPoolConfig(role: RecordRole, options: RecordPoolOptions): Result<PoolConfig> {
  const env = options.env ?? process.env;
  const connectionString = options.connectionString ?? env[RECORD_ROLE_ENV[role]];
  if (!connectionString) return fail("VALIDATION_FAILED", `${RECORD_ROLE_ENV[role]} is not set`);
  let profile = options.profile;
  if (!profile) {
    const read = readBuildProfile(env);
    if (!read.ok) return read;
    profile = read.value;
  }
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    return fail("VALIDATION_FAILED", `${RECORD_ROLE_ENV[role]} is not a connection string`);
  }
  const verified = url.searchParams.get("sslmode") === "verify-full";
  if (profile !== "test" && !verified) {
    return fail("VALIDATION_FAILED", "the record store needs sslmode=verify-full");
  }
  if (!Number.isInteger(options.max) || options.max < 1 || options.max > 5) {
    return fail("VALIDATION_FAILED", "record pool size");
  }
  return ok({
    connectionString,
    max: options.max,
    query_timeout: ROLE_QUERY_TIMEOUT_MS[role],
    connectionTimeoutMillis: CONNECTION_WAIT_MS,
    idleTimeoutMillis: IDLE_CLOSE_MS,
    maxLifetimeSeconds: MAX_LIFETIME_SECONDS,
    types: typeParsers,
    ...(verified ? { ssl: { rejectUnauthorized: true } } : {}),
  });
}

/** One role's pool: a parameterised query answering a `Result`, and a way to close it. */
export interface RecordPool {
  readonly role: RecordRole;
  query<R extends Record<string, unknown>>(
    text: string,
    params?: readonly unknown[],
  ): Promise<Result<R[]>>;
  end(): Promise<void>;
}

interface PgError {
  code?: string;
  message?: string;
}

/** Maps a driver or server error to the store's failures. */
function mapError(error: unknown): Result<never> {
  const { code, message } = (error ?? {}) as PgError;
  if (code === "HBR01") return clockOutOfBounds();
  if (code === "22023" || code === "22007" || code === "22P02" || code === "23505") {
    return invalidArgument();
  }
  if (code === "42501") return fail("INTERNAL", "permission denied");
  if (code === "57014" || message === "Query read timeout") {
    return fail("STORE_UNAVAILABLE", "record store time limit reached");
  }
  return fail("STORE_UNAVAILABLE", "record store unavailable");
}

/** Builds one role's pool from checked settings. */
export function createRecordPool(role: RecordRole, options: RecordPoolOptions): Result<RecordPool> {
  const config = recordPoolConfig(role, options);
  if (!config.ok) return config;
  const pool = new Pool(config.value);
  // An idle connection's error must never crash the process; the next call gets a new one.
  pool.on("error", () => undefined);
  return ok({
    role,
    async query<R extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) {
      let client;
      try {
        client = await pool.connect();
      } catch (error) {
        return mapError(error);
      }
      try {
        const result = await client.query(text, params as unknown[]);
        client.release();
        return ok(result.rows as R[]);
      } catch (error) {
        const { message } = (error ?? {}) as PgError;
        // A connection whose query hit the client time limit is destroyed, not returned (TS-2).
        client.release(message === "Query read timeout" ? true : undefined);
        return mapError(error);
      }
    },
    async end() {
      await pool.end();
    },
  });
}

// ---------- The owner-schema pool on the session server (session-privacy Step 19) ----------

/*
 * The pool of feedback-insights' owner-schema role on the session server (session-privacy
 * security-design section 11: pools of 2 per app process and 5 in the worker; code-generation
 * Step 19). Each process connects only as its own role (`session_feedback_insights_app` or
 * `_worker`), with the connection string its configuration read; outside `test` it must ask for
 * verified TLS (NFR7.1). The role's server-side limits (5 s statement, 2 s lock, 10 s idle in
 * transaction) are set by the owner migration; the store's transaction wrapper caps every call by
 * its deadline (R-05). Statements are unnamed (R-17).
 */

/** Pool sizes per process (session-privacy security-design section 11). */
export const FI_SESSION_POOL_SIZES = Object.freeze({ app: 2, worker: 5 } as const);

/** Getting a connection waits at most 1 s, inside the 5 s call limit. */
export const FI_SESSION_CONNECT_WAIT_MS = 1_000;

/** What the pool is built with. */
export interface FeedbackSessionPoolOptions {
  readonly process: keyof typeof FI_SESSION_POOL_SIZES;
  readonly connectionString: string;
  readonly profile: BuildProfile;
  /** Tests on the throwaway server may wait longer for a connection. */
  readonly connectWaitMs?: number;
}

/** Builds the owner-schema pool, refusing a connection without verified TLS outside `test`. */
export function createFeedbackSessionPool(options: FeedbackSessionPoolOptions): Result<Pool> {
  let url: URL;
  try {
    url = new URL(options.connectionString);
  } catch {
    return fail("VALIDATION_FAILED", "the owner-schema connection string is not a URL");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    return fail("VALIDATION_FAILED", "the owner-schema connection string is not PostgreSQL");
  }
  const verified = url.searchParams.get("sslmode") === "verify-full";
  if (options.profile !== "test" && !verified) {
    return fail("VALIDATION_FAILED", "the owner-schema connection must use sslmode=verify-full");
  }
  const max = FI_SESSION_POOL_SIZES[options.process];
  if (max === undefined) return fail("VALIDATION_FAILED", "the process must be app or worker");
  const pool = new Pool({
    connectionString: options.connectionString,
    max,
    connectionTimeoutMillis: options.connectWaitMs ?? FI_SESSION_CONNECT_WAIT_MS,
    idleTimeoutMillis: 10 * 60 * 1000,
    maxLifetimeSeconds: 30 * 60,
    ...(verified ? { ssl: { rejectUnauthorized: true } } : {}),
  });
  // An error on an idle connection must not end the process; the next call reconnects.
  pool.on("error", () => undefined);
  return ok(pool);
}
