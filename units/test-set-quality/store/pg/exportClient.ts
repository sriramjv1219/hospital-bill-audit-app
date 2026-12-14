import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { TestSetConfig } from "@/units/test-set-quality/config";
import { createTestSetPool, type TestSetPool } from "@/units/test-set-quality/store/pg/pool";

/**
 * The export role's database client (security-design section 1): built only from the export role's
 * connection string in the configuration, and used only by the export builder and its claim (export/builder and export/claim). An ESLint rule refuses any
 * other import of this file.
 */
export function createExportDatabaseClient(
  config: Pick<TestSetConfig, "databaseUrls">,
  options: { readonly allowPlainConnection?: boolean } = {},
): Result<TestSetPool> {
  const url = config.databaseUrls.export;
  if (!url) return fail("VALIDATION_FAILED", "this process holds no export database credential");
  return createTestSetPool("export", { connectionString: url, ...options });
}
