import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import { checkOwnerSchema } from "@/contracts/server/store/ownerSchemaTemplate";
import type { SessionPrivacyConfig } from "@/units/session-privacy/config";
import { createSessionPool, type SessionPool } from "@/units/session-privacy/store/pg/pool";
import { sessionTransaction } from "@/units/session-privacy/store/pg/transaction";
import type { StoreCall } from "@/units/session-privacy/store/store";

/*
 * The worker's and the operator commands' session client (security-design section 2;
 * code-generation Steps 11 and 33): the `session_privacy_worker` pool, built from the worker's own
 * credential, and each owner schema's `remove_expired()` as that role calls it. Never imported by
 * app code (eslint.config.mjs), so the app cannot hold the role that may read and delete the
 * counters or call an owner's `remove_expired`.
 */

/** Builds the worker's pool from its configuration. */
export function createWorkerSessionPool(
  config: SessionPrivacyConfig,
  options: {
    readonly allowPlainConnection?: boolean;
    readonly max?: number;
    readonly connectWaitMs?: number;
  } = {},
): Result<SessionPool> {
  if (config.process === "app") return fail("VALIDATION_FAILED", "not the worker process");
  if (!config.databaseUrl) return fail("VALIDATION_FAILED", "the worker has no session credential");
  return createSessionPool("session_privacy_worker", {
    connectionString: config.databaseUrl,
    allowPlainConnection: options.allowPlainConnection === true && config.profile === "test",
    ...(options.max !== undefined ? { max: options.max } : {}),
    ...(options.connectWaitMs !== undefined ? { connectWaitMs: options.connectWaitMs } : {}),
  });
}

/**
 * One owner schema's `remove_expired()` on the worker pool (security-design section 3; R-10): one
 * unnamed statement in a deadline transaction, answering only the count. The schema name is checked
 * against the template's pattern before it is written into the statement; nothing else is.
 */
export function pgExpiredRowRemover(
  pool: SessionPool,
  schema: string,
): {
  readonly schema: string;
  removeExpired(call?: StoreCall): Promise<Result<number>>;
} {
  if (pool.role !== "session_privacy_worker") {
    throw new Error("remove_expired() is called by session_privacy_worker only");
  }
  const s = checkOwnerSchema(schema);
  return Object.freeze({
    schema: s,
    removeExpired: (call?: StoreCall) =>
      // "once": a repeat after a lost COMMIT answer would report 0 rows removed (the gauge).
      sessionTransaction(pool.pool, call, "once", async (tx) => {
        const rows = await tx.query<{ removed: number }>(`SELECT ${s}.remove_expired() AS removed`);
        return Number(rows[0]?.removed ?? 0);
      }),
  });
}
