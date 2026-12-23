import type { Result } from "@/contracts/types/errors";
import type {
  ResolvedStaffSession,
  ResolveStaffSessionInput,
  StaffRole,
} from "@/contracts/types/interfaces/units";
import { INTERNAL_PAGE_ROLES, pathOf, SIGN_IN_PAGE } from "@/units/internal-ui/access/pageRoles";

/*
 * What the page guard decides (internal-ui W1; BR1.1 to BR1.4; NFR7.1; security-design section 3;
 * code-generation Step 15). Pure apart from the session read it is given, so every answer is tested
 * without Next.js. `guardPage.ts` reads the cookie and acts on the decision.
 */

/** The staff member a page draws for. */
export interface PageStaff {
  /** The staff member's ID, so a page can tell its own records (W7 step 3: the proposer). */
  readonly staffId: string;
  readonly displayName: string;
  readonly roles: readonly StaffRole[];
}

/** The guard's answer. */
export type GuardDecision =
  | { readonly kind: "allowed"; readonly staff: PageStaff }
  | { readonly kind: "sign-in"; readonly redirectTo: string }
  | { readonly kind: "unavailable" }
  | { readonly kind: "no-access"; readonly staff?: PageStaff };

/** The session read the guard uses (rules-access `resolveStaffSession`, CN-IU1). */
export type ResolveSession = (
  input: ResolveStaffSessionInput,
) => Promise<Result<ResolvedStaffSession>>;

/** The sign-in address that comes back to `path` (BR1.4). */
export function signInAddress(path: string): string {
  return `${SIGN_IN_PAGE}?returnTo=${encodeURIComponent(path)}`;
}

/**
 * Decides one page request: unknown page or no role in common is "no access" (deny by default),
 * no or ended session is a redirect to sign-in with this page as `returnTo`, a store that cannot be
 * read is the fail-closed page with no redirect (no sign-in loop, BR1.1).
 */
export async function decideGuard(input: {
  readonly pattern: string;
  readonly values?: Readonly<Record<string, string>>;
  readonly staffCookie: string | undefined;
  readonly resolve: ResolveSession;
}): Promise<GuardDecision> {
  const roles = INTERNAL_PAGE_ROLES[input.pattern];
  if (roles === undefined || roles.length === 0) return { kind: "no-access" };
  let path: string;
  try {
    path = pathOf(input.pattern, input.values);
  } catch {
    return { kind: "no-access" };
  }
  let session: Result<ResolvedStaffSession>;
  try {
    session = await input.resolve(
      input.staffCookie !== undefined && input.staffCookie !== ""
        ? { staffCookie: input.staffCookie }
        : {},
    );
  } catch {
    return { kind: "unavailable" };
  }
  if (!session.ok) {
    return session.error.code === "NOT_SIGNED_IN"
      ? { kind: "sign-in", redirectTo: signInAddress(path) }
      : { kind: "unavailable" };
  }
  const staff = {
    staffId: session.value.staffId,
    displayName: session.value.displayName,
    roles: session.value.roles,
  };
  return session.value.roles.some((r) => roles.includes(r))
    ? { kind: "allowed", staff }
    : { kind: "no-access", staff };
}
