import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { SessionPrivacyConfig } from "@/units/session-privacy/config";
import { createSessionPool, type SessionPool } from "@/units/session-privacy/store/pg/pool";

/*
 * The worker's and the operator commands' session client (security-design section 2;
 * code-generation Step 11): the `session_privacy_worker` pool, built from the worker's own
 * credential. Never imported by app code (eslint.config.mjs), so the app cannot hold the role that
 * may read and delete the counters or call an owner's `remove_expired`.
 */

/** Builds the worker's pool from its configuration. */
export function createWorkerSessionPool(
  config: SessionPrivacyConfig,
  options: { readonly allowPlainConnection?: boolean } = {},
): Result<SessionPool> {
  if (config.process === "app") return fail("VALIDATION_FAILED", "not the worker process");
  if (!config.databaseUrl) return fail("VALIDATION_FAILED", "the worker has no session credential");
  return createSessionPool("session_privacy_worker", {
    connectionString: config.databaseUrl,
    allowPlainConnection: options.allowPlainConnection === true && config.profile === "test",
  });
}
