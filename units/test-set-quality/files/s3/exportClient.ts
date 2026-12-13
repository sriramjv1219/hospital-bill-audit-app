import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { TestSetConfig } from "@/units/test-set-quality/config";
import {
  S3ObjectStore,
  s3ClientFor,
  s3LocationOf,
} from "@/units/test-set-quality/files/s3/s3ObjectStore";

/**
 * The export file credential's view of the file area (security-design section 1): built only from
 * the export credential in the configuration. Imported only by export/builder and export/claim; an ESLint rule refuses any
 * other import of this file.
 */
export function createExportObjectStore(
  config: Pick<TestSetConfig, "s3" | "fileCredentials">,
  options: { readonly allowPlainEndpoint?: boolean } = {},
): Result<S3ObjectStore> {
  const location = s3LocationOf(config);
  if (!location.ok) return location;
  const credential = config.fileCredentials.export;
  if (!credential) return fail("VALIDATION_FAILED", "this process holds no export file credential");
  const client = s3ClientFor(location.value, credential, options);
  if (!client.ok) return client;
  return { ok: true, value: new S3ObjectStore(client.value, location.value) };
}
