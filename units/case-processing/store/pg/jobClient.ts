import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { CaseProcessingConfig } from "@/units/case-processing/config";
import {
  createProcessingPool,
  JOB_POOL_SIZE,
  type ProcessingPool,
} from "@/units/case-processing/store/pg/pool";

/**
 * The `cp_job` database client (security-design section 1): the worker's executor, lease keeper,
 * claimer, scheduler and heartbeat, 6 connections. Built only in the worker process; an ESLint rule
 * refuses any import of this file outside `units/case-processing/worker/` and the tests (NFR7.2).
 */
export function createJobClient(
  config: Pick<CaseProcessingConfig, "process" | "jobDatabaseUrl">,
  options: { readonly allowPlainConnection?: boolean; readonly max?: number } = {},
): Result<ProcessingPool> {
  if (config.process !== "worker") return fail("VALIDATION_FAILED", "not the worker process");
  if (!config.jobDatabaseUrl) {
    return fail("VALIDATION_FAILED", "this process holds no cp_job credential");
  }
  return createProcessingPool("cp_job", {
    connectionString: config.jobDatabaseUrl,
    max: options.max ?? JOB_POOL_SIZE,
    ...(options.allowPlainConnection ? { allowPlainConnection: true } : {}),
  });
}
