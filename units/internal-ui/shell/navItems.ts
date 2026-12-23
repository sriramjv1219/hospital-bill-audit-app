import type { StaffRole } from "@/contracts/types/interfaces/units";
import { INTERNAL_PAGE_ROLES, PAGES_NOT_BUILT } from "@/units/internal-ui/access/pageRoles";
import type { TextKey } from "@/text/catalogue";

/*
 * The area navigation's items (internal-ui W1 step 7; BR1.3; code-generation Step 17): the pages
 * without path values, by area. An item shows only when the session's roles meet the page's row
 * in INTERNAL_PAGE_ROLES and the page is built; the API checks the role again on every call.
 */
export interface NavItem {
  readonly path: string;
  readonly text: TextKey;
  /** Test-set pages show bill data: their links never prefetch (BR1.6). */
  readonly prefetch: boolean;
}

export interface NavArea {
  readonly area: TextKey;
  readonly items: readonly NavItem[];
}

export const NAV_AREAS: readonly NavArea[] = Object.freeze([
  {
    area: "internal.area.rules",
    items: [
      { path: "/internal/rules/checks", text: "internal.page.rules-checks", prefetch: true },
      {
        path: "/internal/rules/reference-items",
        text: "internal.page.rules-reference-items",
        prefetch: true,
      },
      { path: "/internal/rules/catalogue", text: "internal.page.rules-catalogue", prefetch: true },
      {
        path: "/internal/rules/labelling-settings",
        text: "internal.page.rules-labelling-settings",
        prefetch: true,
      },
      { path: "/internal/rules/changes", text: "internal.page.rules-changes", prefetch: true },
      { path: "/internal/rules/overdue", text: "internal.page.rules-overdue", prefetch: true },
      { path: "/internal/rules/tools", text: "internal.page.rules-tools", prefetch: true },
    ],
  },
  {
    area: "internal.area.test-set",
    items: [
      { path: "/internal/test-set/bills", text: "internal.page.test-set-bills", prefetch: false },
      {
        path: "/internal/test-set/labelling",
        text: "internal.page.test-set-labelling",
        prefetch: false,
      },
      { path: "/internal/test-set/bills/new", text: "internal.page.test-set-new", prefetch: false },
      {
        path: "/internal/test-set/withdrawals",
        text: "internal.page.test-set-withdrawals",
        prefetch: false,
      },
      {
        path: "/internal/test-set/quarantine",
        text: "internal.page.test-set-quarantine",
        prefetch: false,
      },
      {
        path: "/internal/test-set/coverage",
        text: "internal.page.test-set-coverage",
        prefetch: false,
      },
    ],
  },
  {
    area: "internal.area.quality",
    items: [
      { path: "/internal/quality/runs", text: "internal.page.quality-runs", prefetch: false },
      {
        path: "/internal/quality/promotions",
        text: "internal.page.quality-promotions",
        prefetch: false,
      },
      {
        path: "/internal/quality/dashboard",
        text: "internal.page.quality-dashboard",
        prefetch: false,
      },
      { path: "/internal/quality/exports", text: "internal.page.quality-exports", prefetch: false },
    ],
  },
  {
    area: "internal.area.admin",
    items: [
      { path: "/internal/admin/accounts", text: "internal.page.admin-accounts", prefetch: true },
      {
        path: "/internal/admin/access-log",
        text: "internal.page.admin-access-log",
        prefetch: false,
      },
      { path: "/internal/admin/residency", text: "internal.page.admin-residency", prefetch: false },
    ],
  },
  {
    area: "internal.area.support",
    items: [{ path: "/internal/support", text: "internal.page.support", prefetch: true }],
  },
]);

/** The areas and items `roles` may open, built pages only; an area with no item is left out. */
export function visibleAreas(
  roles: readonly StaffRole[],
  notBuilt: ReadonlySet<string> = PAGES_NOT_BUILT,
): NavArea[] {
  return NAV_AREAS.map((a) => ({
    area: a.area,
    items: a.items.filter((item) => {
      const allowed = INTERNAL_PAGE_ROLES[item.path] ?? [];
      return !notBuilt.has(item.path) && roles.some((r) => allowed.includes(r));
    }),
  })).filter((a) => a.items.length > 0);
}
