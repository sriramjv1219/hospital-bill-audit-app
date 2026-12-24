import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { CaseProcessingConfig } from "@/units/case-processing/config";
import {
  createProcessingPool,
  OPERATIONS_POOL_SIZES,
  type ProcessingPool,
} from "@/units/case-processing/store/pg/pool";

/**
 * The `cp_operations` database client (security-design section 1): the app process, and in the
 * worker the lease check and the calls made through other units' jobs. Built only from the
 * process's configuration: 3 connections per app process, 4 in the worker.
 */
export function createOperationsClient(
  config: Pick<CaseProcessingConfig, "process" | "operationsDatabaseUrl">,
  options: { readonly allowPlainConnection?: boolean; readonly max?: number } = {},
): Result<ProcessingPool> {
  if (!config.operationsDatabaseUrl) {
    return fail("VALIDATION_FAILED", "this process holds no cp_operations credential");
  }
  return createProcessingPool("cp_operations", {
    connectionString: config.operationsDatabaseUrl,
    max: options.max ?? OPERATIONS_POOL_SIZES[config.process],
    ...(options.allowPlainConnection ? { allowPlainConnection: true } : {}),
  });
}
