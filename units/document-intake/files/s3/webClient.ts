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
 * The web object-store credential's view of the intake bucket (put, get and delete on intake/*, no listing;
 * security-design section 1). Built only from the web process's configuration; an ESLint rule
 * refuses any import of this file outside the unit's facade and its file store.
 */
export function createWebByteStore(
  config: Pick<IntakeConfig, "process" | "s3" | "fileCredential">,
  options: { readonly allowPlainEndpoint?: boolean } = {},
): Result<S3ByteStore> {
  if (config.process !== "web") return fail("VALIDATION_FAILED", "not the web process");
  const location = intakeS3LocationOf(config);
  if (!location.ok) return location;
  if (!config.fileCredential) {
    return fail("VALIDATION_FAILED", "this process holds no web file credential");
  }
  const client = intakeS3Client(location.value, config.fileCredential, options);
  if (!client.ok) return client;
  return { ok: true, value: new S3ByteStore(client.value, location.value) };
}
