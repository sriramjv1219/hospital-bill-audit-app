import type { StaffRole } from "@/contracts/types/interfaces/units";

/*
 * The one table of page roles (internal-ui BR1.2, BR1.7; NFR7.2; security-design section 3;
 * code-generation Step 15). Each page's roles are the union of the `x-roles` of the C2 operations it
 * calls (`INTERNAL_PAGE_OPERATIONS`), kept equal by test (b). Deny by default: a page with no row is
 * refused. Sign-in is the only page without a guard (it has an empty row and is reached signed out);
 * Home calls nothing and is open to every staff role. Frozen; data only.
 */

/** Every staff role, for the pages any signed-in staff member may open. */
export const ALL_STAFF_ROLES: readonly StaffRole[] = Object.freeze([
  "support",
  "ops",
  "domain-admin",
]);

const OPS_ADMIN: readonly StaffRole[] = Object.freeze(["ops", "domain-admin"]);
const OPS: readonly StaffRole[] = Object.freeze(["ops"]);
const ADMIN: readonly StaffRole[] = Object.freeze(["domain-admin"]);

/** The page that is reached signed out and runs no guard. */
export const SIGN_IN_PAGE = "/internal/sign-in";

/** The Home page, used when a `returnTo` is not an internal page. */
export const HOME_PAGE = "/internal";

/** The roles of every internal page by route pattern (functional-spec section 3). */
export const INTERNAL_PAGE_ROLES: Readonly<Record<string, readonly StaffRole[]>> = Object.freeze({
  [SIGN_IN_PAGE]: Object.freeze([]),
  [HOME_PAGE]: ALL_STAFF_ROLES,
  "/internal/rules/checks": OPS_ADMIN,
  "/internal/rules/checks/{checkId}": OPS_ADMIN,
  "/internal/rules/reference-items": OPS_ADMIN,
  "/internal/rules/catalogue": ADMIN,
  "/internal/rules/labelling-settings": ADMIN,
  "/internal/rules/changes": OPS_ADMIN,
  "/internal/rules/changes/{changeId}": OPS_ADMIN,
  "/internal/rules/overdue": OPS_ADMIN,
  "/internal/rules/tools": OPS,
  "/internal/test-set/bills": OPS_ADMIN,
  "/internal/test-set/labelling": OPS_ADMIN,
  "/internal/test-set/bills/new": OPS,
  "/internal/test-set/bills/{testBillId}": OPS_ADMIN,
  "/internal/test-set/bills/{testBillId}/identifier-check": OPS_ADMIN,
  "/internal/test-set/bills/{testBillId}/label": OPS_ADMIN,
  "/internal/test-set/bills/{testBillId}/reconcile": OPS_ADMIN,
  "/internal/test-set/bills/{testBillId}/withdraw": OPS,
  "/internal/test-set/withdrawals": OPS,
  "/internal/test-set/quarantine": OPS,
  "/internal/test-set/quarantine/{testBillId}": OPS,
  "/internal/test-set/coverage": OPS_ADMIN,
  "/internal/quality/runs": OPS_ADMIN,
  "/internal/quality/runs/{runId}": OPS_ADMIN,
  "/internal/quality/promotions": OPS_ADMIN,
  // The screen inventory says ops; BR1.7's union of its calls (GET accuracy-runs is ops and
  // domain-admin) is ops and domain-admin. The table follows BR1.7; the page shows the promote
  // action to ops only. Listed for the founder at the Group 1 review.
  "/internal/quality/promote/{checkId}": OPS_ADMIN,
  "/internal/quality/dashboard": OPS_ADMIN,
  "/internal/quality/exports": OPS,
  "/internal/admin/accounts": OPS,
  "/internal/admin/access-log": OPS,
  "/internal/admin/residency": OPS,
  "/internal/support": ALL_STAFF_ROLES,
});

/** The pages built in Group 2 (code-generation Steps 20 to 27): the rule library and quality pages. */
const GROUP_2_PAGES: ReadonlySet<string> = new Set([
  "/internal/rules/checks",
  "/internal/rules/checks/{checkId}",
  "/internal/rules/reference-items",
  "/internal/rules/catalogue",
  "/internal/rules/labelling-settings",
  "/internal/rules/changes",
  "/internal/rules/changes/{changeId}",
  "/internal/rules/overdue",
  "/internal/rules/tools",
  "/internal/quality/runs",
  "/internal/quality/promotions",
  "/internal/quality/promote/{checkId}",
]);

/** The pages built in Group 3 (code-generation Steps 31 to 39): the test-set pages. */
const GROUP_3_PAGES: ReadonlySet<string> = new Set(
  Object.keys(INTERNAL_PAGE_ROLES).filter((p) => p.startsWith("/internal/test-set/")),
);

/** The pages under `app/internal/` not built yet (Groups 1 to 3 built; Step 47 empties it). */
export const PAGES_NOT_BUILT: ReadonlySet<string> = new Set(
  Object.keys(INTERNAL_PAGE_ROLES).filter(
    (p) => p !== SIGN_IN_PAGE && p !== HOME_PAGE && !GROUP_2_PAGES.has(p) && !GROUP_3_PAGES.has(p),
  ),
);

/** The route pattern a concrete internal path is a page of, or undefined. */
export function pagePatternOf(path: string): string | undefined {
  if (path.length > 200 || !path.startsWith(HOME_PAGE)) return undefined;
  const segments = path.split("/");
  for (const pattern of Object.keys(INTERNAL_PAGE_ROLES)) {
    const want = pattern.split("/");
    if (want.length !== segments.length) continue;
    const fits = want.every((w, i) => {
      const got = segments[i]!;
      if (w.startsWith("{") && w.endsWith("}")) return /^[A-Za-z0-9_-]{1,64}$/.test(got);
      return w === got;
    });
    if (fits) return pattern;
  }
  return undefined;
}

/**
 * The internal page path to return to after sign-in, or Home (W2 step 3): only a path that is one
 * of the pages above, with no query, fragment, `..`, doubled slash or backslash. rules-access checks
 * it again on the callback.
 */
export function safeReturnTo(path: string | undefined | null): string {
  if (typeof path !== "string") return HOME_PAGE;
  if (/[?#\\]|\/\/|\.\.|%/.test(path)) return HOME_PAGE;
  const pattern = pagePatternOf(path);
  if (pattern === undefined || pattern === SIGN_IN_PAGE) return HOME_PAGE;
  return path;
}

/** The concrete path of a page from its pattern and its path values. */
export function pathOf(pattern: string, values: Readonly<Record<string, string>> = {}): string {
  return pattern.replace(/\{(\w+)\}/g, (_m, name: string) => {
    const value = values[name];
    if (value === undefined || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
      throw new Error(`no usable value for {${name}}`);
    }
    return value;
  });
}
