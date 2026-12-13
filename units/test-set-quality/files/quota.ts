import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail, okVoid } from "@/contracts/server/errors/result";
import type { Bucket } from "@/units/test-set-quality/files/keys";
import type { UsageSource } from "@/units/test-set-quality/files/objectStore";

/** The share of a bucket's quota at which a new original or page is refused (infrastructure "File-area sizing"). */
export const QUOTA_REFUSAL_RATIO = 0.95;

/**
 * Refuses a new original or page with `STORE_UNAVAILABLE` once the bucket is at 95% of its quota or
 * more, before any byte is stored (infrastructure-specification "File-area sizing"; NFR14.6). With no
 * quota set the check passes; if the usage cannot be read the request is refused, never let through.
 */
export async function checkQuota(
  usage: UsageSource | undefined,
  bucket: Bucket,
  quotaBytes: number | undefined,
): Promise<Result<void>> {
  if (quotaBytes === undefined || usage === undefined) return okVoid();
  const used = await usage.usedBytes(bucket);
  if (!used.ok) return fail("STORE_UNAVAILABLE", "file-area usage could not be read");
  if (used.value >= quotaBytes * QUOTA_REFUSAL_RATIO) {
    return fail("STORE_UNAVAILABLE", "file area at 95% of its quota");
  }
  return okVoid();
}
