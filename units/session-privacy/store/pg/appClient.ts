import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { SessionPrivacyConfig } from "@/units/session-privacy/config";
import { createSessionPool, type SessionPool } from "@/units/session-privacy/store/pg/pool";

/*
 * The app process's session client (security-design section 2; code-generation Step 11): the
 * `session_privacy_app` pool, built from the app process's own credential. The app holds only this
 * role; the worker's client is refused to app code by the import rules (eslint.config.mjs).
 */

/** Builds the app's pool from its configuration. */
export function createAppSessionPool(
  config: SessionPrivacyConfig,
  options: { readonly allowPlainConnection?: boolean } = {},
): Result<SessionPool> {
  if (config.process !== "app") return fail("VALIDATION_FAILED", "not the app process");
  if (!config.databaseUrl) return fail("VALIDATION_FAILED", "the app has no session credential");
  return createSessionPool("session_privacy_app", {
    connectionString: config.databaseUrl,
    allowPlainConnection: options.allowPlainConnection === true && config.profile === "test",
  });
}
