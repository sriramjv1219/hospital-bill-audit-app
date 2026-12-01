import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { BuildProfile, ConfigEnv } from "@/contracts/server/config/runtimeConfig";
import { fail, ok } from "@/contracts/server/errors/result";
import { READER_TIERS, type ReaderTier } from "@/units/bill-analysis/model/approvedReader";

/**
 * The reader tier for a build profile (security-design.md section 1; change note CN-10): `test`
 * and `skeleton` are always the code-test tier, `reader-test` is the reader test environment,
 * and `launch` takes `READER_TIER` from the environment (`production-synthetic` or
 * `production-real`), refusing anything else.
 */
export function readerTierFor(
  profile: BuildProfile,
  env: ConfigEnv = process.env,
): Result<ReaderTier> {
  if (profile === "test" || profile === "skeleton") return ok("code-tests");
  if (profile === "reader-test") return ok("reader-test");
  const raw = env.READER_TIER;
  if (raw === "production-synthetic" || raw === "production-real") return ok(raw);
  return fail("VALIDATION_FAILED", "READER_TIER must name a production tier in the launch profile");
}

/** True for a known tier name. */
export function isReaderTier(value: unknown): value is ReaderTier {
  return typeof value === "string" && (READER_TIERS as readonly string[]).includes(value);
}
