import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { TestSetConfig } from "@/units/test-set-quality/config";
import { createTestSetPool, type TestSetPool } from "@/units/test-set-quality/store/pg/pool";

/**
 * The render role's database client (security-design section 1): built only from the render role's
 * connection string in the configuration, and used only by the render job (render/renderJob.ts). An ESLint rule refuses any
 * other import of this file.
 */
export function createRenderDatabaseClient(
  config: Pick<TestSetConfig, "databaseUrls">,
  options: { readonly allowPlainConnection?: boolean } = {},
): Result<TestSetPool> {
  const url = config.databaseUrls.render;
  if (!url) return fail("VALIDATION_FAILED", "this process holds no render database credential");
  return createTestSetPool("render", { connectionString: url, ...options });
}
