import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { getContainer } from "@/contracts/standins/container";
import { decideGuard, type GuardDecision } from "@/units/internal-ui/access/guardDecision";

/*
 * The page guard (internal-ui W1; NFR7.1; security-design section 3; code-generation Step 15). It
 * runs first in every page's server part except sign-in, because a layout is not rendered again on
 * a client-side move. It reads `hbc_staff` with `cookies()` and asks rules-access through the
 * container, the same entry the C2 route boundary uses; it writes no access-log entry (no data is
 * read). A signed-out request is redirected to sign-in; every other answer is drawn by the page.
 *
 * It awaits `connection()` after reading the cookie and before the session check. A page renders
 * beside its layout, so the layout's own `connection()` does not cover it: without this, the session
 * check's clock read (`new Date()`) ran in the request's runtime prefetch stage, and Next.js logged
 * "encountered the unstable value `new Date()` while prerendering" on every guarded page (Group 4).
 */

/** The staff cookie's name, as rules-access sets it. */
export const STAFF_COOKIE_NAME = "hbc_staff";

/** Guards one page; redirects to sign-in, else answers what the page draws. */
export async function guardPage(
  pattern: string,
  values?: Readonly<Record<string, string>>,
): Promise<Exclude<GuardDecision, { kind: "sign-in" }>> {
  const jar = await cookies();
  await connection();
  const container = getContainer();
  const decision = await decideGuard({
    pattern,
    ...(values ? { values } : {}),
    staffCookie: jar.get(STAFF_COOKIE_NAME)?.value,
    resolve: (input) => container.rulesAccess.resolveStaffSession(input),
  });
  if (decision.kind === "sign-in") redirect(decision.redirectTo);
  return decision;
}
