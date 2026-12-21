import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { IntakeConfig } from "@/units/document-intake/config";
import { createIntakePool, type IntakePool } from "@/units/document-intake/store/pg/pool";

/**
 * The worker's database client (`di_worker`; security-design section 1). Built only from the
 * worker's configuration; an ESLint rule refuses any import of this file outside the unit's
 * facade and its store.
 */
export function createWorkerDatabaseClient(
  config: Pick<IntakeConfig, "process" | "databaseUrl">,
  options: { readonly allowPlainConnection?: boolean; readonly max?: number } = {},
): Result<IntakePool> {
  if (config.process !== "worker") return fail("VALIDATION_FAILED", "not the worker process");
  if (!config.databaseUrl) {
    return fail("VALIDATION_FAILED", "this process holds no worker database credential");
  }
  return createIntakePool("worker", { connectionString: config.databaseUrl, ...options });
}
