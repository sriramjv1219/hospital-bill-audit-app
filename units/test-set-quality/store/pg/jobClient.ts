import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { TestSetConfig } from "@/units/test-set-quality/config";
import { createTestSetPool, type TestSetPool } from "@/units/test-set-quality/store/pg/pool";

/**
 * The job role's database client (security-design section 1): built only from the job role's
 * connection string in the configuration, and used only by the hourly jobs and the restore checklist (jobs/ and restore/). An ESLint rule refuses any
 * other import of this file.
 */
export function createJobDatabaseClient(
  config: Pick<TestSetConfig, "databaseUrls">,
  options: { readonly allowPlainConnection?: boolean } = {},
): Result<TestSetPool> {
  const url = config.databaseUrls.job;
  if (!url) return fail("VALIDATION_FAILED", "this process holds no job database credential");
  return createTestSetPool("job", { connectionString: url, ...options });
}
