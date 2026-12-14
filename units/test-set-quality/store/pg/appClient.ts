import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { TestSetConfig } from "@/units/test-set-quality/config";
import { createTestSetPool, type TestSetPool } from "@/units/test-set-quality/store/pg/pool";

/**
 * The app role's database client (security-design section 1): built only from the app role's
 * connection string in the configuration, and used only by the web app's routes, the beta sink, the identifier check, withdrawal and the health route. An ESLint rule refuses any
 * other import of this file.
 */
export function createAppDatabaseClient(
  config: Pick<TestSetConfig, "databaseUrls">,
  options: { readonly allowPlainConnection?: boolean } = {},
): Result<TestSetPool> {
  const url = config.databaseUrls.app;
  if (!url) return fail("VALIDATION_FAILED", "this process holds no app database credential");
  return createTestSetPool("app", { connectionString: url, ...options });
}
