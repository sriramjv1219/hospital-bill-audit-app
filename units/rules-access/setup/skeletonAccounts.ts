import "server-only";
import { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { BuildProfile } from "@/contracts/server/config/runtimeConfig";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { Roles, type StaffAccount } from "@/units/rules-access/model/access";

/** One synthetic staff account for the skeleton (SKELETON_STAFF_ACCOUNTS). */
const SkeletonAccount = z.strictObject({
  displayName: z.string().min(1).max(100),
  subject: z.string().min(1).max(256),
  roles: Roles,
  active: z.boolean().optional(),
});

/**
 * The skeleton's synthetic staff accounts (plan Step 19): a JSON list in SKELETON_STAFF_ACCOUNTS, read
 * only in the `skeleton` and `test` profiles and only with a provider configured, so the end-to-end
 * tests can sign in through the fake provider. The skeleton keeps everything in memory and has no
 * builder's machine to run the first-account command against; a real store is set up with that
 * command instead (BR9.3). Names and subjects must be invented.
 */
export function readSkeletonAccounts(
  raw: string | undefined,
  profile: BuildProfile,
  issuer: string | undefined,
  now: Date = new Date(),
): Result<StaffAccount[]> {
  if (!raw) return ok([]);
  if (profile !== "skeleton" && profile !== "test")
    return fail("VALIDATION_FAILED", "SKELETON_STAFF_ACCOUNTS is only read in the skeleton");
  if (!issuer) return fail("VALIDATION_FAILED", "SKELETON_STAFF_ACCOUNTS needs STAFF_OIDC_ISSUER");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail("VALIDATION_FAILED", "SKELETON_STAFF_ACCOUNTS is not JSON");
  }
  const list = z.array(SkeletonAccount).max(20).safeParse(parsed);
  if (!list.success)
    return fail("VALIDATION_FAILED", "SKELETON_STAFF_ACCOUNTS is not a list of accounts");
  return ok(
    list.data.map((a) => {
      const active = a.active ?? true;
      return {
        staffId: newId("StaffId"),
        displayName: a.displayName,
        roles: [...a.roles],
        issuer,
        subject: a.subject,
        active,
        createdAt: now.toISOString(),
        ...(active ? {} : { deactivatedAt: now.toISOString() }),
      };
    }),
  );
}
