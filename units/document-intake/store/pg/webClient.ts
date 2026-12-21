import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { IntakeConfig } from "@/units/document-intake/config";
import { createIntakePool, type IntakePool } from "@/units/document-intake/store/pg/pool";

/**
 * The web process's database client (`di_web`; security-design section 1). Built only from the
 * web process's configuration; an ESLint rule refuses any import of this file outside the unit's
 * facade and its store.
 */
export function createWebDatabaseClient(
  config: Pick<IntakeConfig, "process" | "databaseUrl">,
  options: { readonly allowPlainConnection?: boolean; readonly max?: number } = {},
): Result<IntakePool> {
  if (config.process !== "web") return fail("VALIDATION_FAILED", "not the web process");
  if (!config.databaseUrl)
    return fail("VALIDATION_FAILED", "this process holds no web database credential");
  return createIntakePool("web", { connectionString: config.databaseUrl, ...options });
}
