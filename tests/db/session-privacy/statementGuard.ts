// The statement guard of the pooler pass (code-generation Step 39; NFR Design R-17; NFR14.7). The
// session stores must work through a transaction-mode pooler, where consecutive transactions of one
// client may run on different server connections. So they use unnamed statements only and no
// session-scoped feature: no session `SET`, session advisory lock, `LISTEN`/`NOTIFY`, temporary
// table, `PREPARE` or `WITH HOLD` cursor. Armed on every pool the database harness hands out when
// `SESSION_PRIVACY_TEST_VIA_POOLER=1` (and by its own test), it makes any such query fail the test.
import type { Pool, PoolClient } from "pg";

/** Session-scoped statements a transaction-mode pooler cannot keep (R-17). */
const SESSION_SCOPED: readonly [RegExp, string][] = [
  [/^\s*SET\s+(?!LOCAL\b|TRANSACTION\b|CONSTRAINTS\b)/i, "a session SET"],
  [/^\s*RESET\b/i, "a session RESET"],
  [/\bpg_(try_)?advisory_lock(_shared)?\s*\(/i, "a session advisory lock"],
  [/^\s*(LISTEN|UNLISTEN|NOTIFY)\b/i, "LISTEN or NOTIFY"],
  [/\bCREATE\s+(GLOBAL\s+|LOCAL\s+)?(TEMP|TEMPORARY)\b/i, "a temporary table"],
  [/^\s*PREPARE\b/i, "a prepared statement"],
  [/\bWITH\s+HOLD\b/i, "a WITH HOLD cursor"],
  [/\bset_config\s*\([^)]*,\s*false\s*\)/i, "a session set_config"],
];

/** The reason `query` is refused, or undefined when it is safe for the pooler. */
export function refusedBecause(query: unknown): string | undefined {
  if (query && typeof query === "object") {
    const config = query as { name?: unknown; text?: unknown };
    if (config.name !== undefined) return "a named statement";
    return refusedBecause(config.text);
  }
  if (typeof query !== "string") return undefined;
  for (const [pattern, what] of SESSION_SCOPED) if (pattern.test(query)) return what;
  return undefined;
}

/** Thrown for a query the pooler cannot carry. */
export class PoolerUnsafeQuery extends Error {}

/** A refused query fails like a failing query would: as a rejected promise. */
function refuse(why: string): Promise<never> {
  return Promise.reject(
    new PoolerUnsafeQuery(`not safe through a transaction-mode pooler: ${why}`),
  );
}

/** Wraps one client so a refused query fails at once, before it reaches the server. */
function guardClient(client: PoolClient): void {
  const marked = client as PoolClient & { __poolerGuard?: true };
  if (marked.__poolerGuard) return;
  marked.__poolerGuard = true;
  const query = client.query.bind(client) as (...args: unknown[]) => unknown;
  (client as unknown as { query: (...args: unknown[]) => unknown }).query = (...args) => {
    const why = refusedBecause(args[0]);
    if (why) return refuse(why);
    return query(...args);
  };
}

/** Arms the guard on every client of `pool`, and on the pool's own `query`. */
export function armStatementGuard<P extends Pool>(pool: P): P {
  pool.on("connect", guardClient);
  const query = pool.query.bind(pool) as (...args: unknown[]) => unknown;
  (pool as unknown as { query: (...args: unknown[]) => unknown }).query = (...args) => {
    const why = refusedBecause(args[0]);
    if (why) return refuse(why);
    return query(...args);
  };
  return pool;
}

/** True when this run goes through the throwaway pooler. */
export const VIA_POOLER = process.env.SESSION_PRIVACY_TEST_VIA_POOLER === "1";
