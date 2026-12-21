import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { IntakeConfig } from "@/units/document-intake/config";
import {
  intakeS3Client,
  intakeS3LocationOf,
  S3ByteStore,
} from "@/units/document-intake/files/s3/s3ByteStore";

/**
 * The worker object-store credential's view of the intake bucket (get, delete and listing on intake/*, no put;
 * security-design section 1). Built only from the worker process's configuration; an ESLint rule
 * refuses any import of this file outside the unit's facade and its file store.
 */
export function createWorkerByteStore(
  config: Pick<IntakeConfig, "process" | "s3" | "fileCredential">,
  options: { readonly allowPlainEndpoint?: boolean } = {},
): Result<S3ByteStore> {
  if (config.process !== "worker") return fail("VALIDATION_FAILED", "not the worker process");
  const location = intakeS3LocationOf(config);
  if (!location.ok) return location;
  if (!config.fileCredential) {
    return fail("VALIDATION_FAILED", "this process holds no worker file credential");
  }
  const client = intakeS3Client(location.value, config.fileCredential, options);
  if (!client.ok) return client;
  return { ok: true, value: new S3ByteStore(client.value, location.value) };
}
