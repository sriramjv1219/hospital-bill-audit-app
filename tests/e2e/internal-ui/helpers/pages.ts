// The pure parts of the internal-ui end-to-end harness (code-generation Step 18; Infrastructure
// Design cicd-pipeline section 2, R-13): which synthetic account loads each page, which pages are
// checked, and the page classifier. No Playwright import, so Jest tests it
// (tests/unit/internal-ui/e2eHelpers.test.ts). Every account and subject is invented.
import type { StaffRole } from "@/contracts/types/interfaces/units";
import {
  HOME_PAGE,
  INTERNAL_PAGE_ROLES,
  PAGES_NOT_BUILT,
  SIGN_IN_PAGE,
} from "@/units/internal-ui/access/pageRoles";

/** A synthetic staff account of the skeleton app. */
export interface E2eAccount {
  readonly displayName: string;
  readonly subject: string;
  readonly roles: readonly StaffRole[];
}

/** The skeleton app's synthetic staff accounts; `playwright.config.ts` hands them to the server. */
export const E2E_STAFF_ACCOUNTS: readonly E2eAccount[] = Object.freeze([
  { displayName: "Synthetic E2E Ops", subject: "synthetic-e2e-ops", roles: ["ops"] },
  { displayName: "Synthetic E2E Support", subject: "synthetic-e2e-support", roles: ["support"] },
  {
    displayName: "Synthetic E2E Admin",
    subject: "synthetic-e2e-admin",
    roles: ["ops", "domain-admin"],
  },
]);

const bySubject = (subject: string) => E2E_STAFF_ACCOUNTS.find((a) => a.subject === subject);

/**
 * The account that loads `pattern` (R-13): none for sign-in, ops for Home, support for the support
 * page, the admin account for domain-admin-only pages, else the first account the row allows.
 * Throws when no account meets the row, so a new role never passes unchecked.
 */
export function accountFor(
  pattern: string,
  roles: Readonly<Record<string, readonly StaffRole[]>> = INTERNAL_PAGE_ROLES,
  accounts: readonly E2eAccount[] = E2E_STAFF_ACCOUNTS,
): E2eAccount | null {
  const row = roles[pattern];
  if (row === undefined) throw new Error(`${pattern} has no row in INTERNAL_PAGE_ROLES`);
  if (pattern === SIGN_IN_PAGE) return null;
  const meets = (a: E2eAccount) => a.roles.some((r) => row.includes(r));
  const preferred =
    pattern === HOME_PAGE
      ? bySubject("synthetic-e2e-ops")
      : pattern === "/internal/support"
        ? bySubject("synthetic-e2e-support")
        : row.length === 1 && row[0] === "domain-admin"
          ? bySubject("synthetic-e2e-admin")
          : undefined;
  const chosen =
    (preferred && accounts.includes(preferred) && meets(preferred) ? preferred : undefined) ??
    accounts.find(meets);
  if (!chosen) throw new Error(`no synthetic account meets the row of ${pattern}`);
  return chosen;
}

/** The pages the per-page checks load: every row, less the pages not built yet. */
export function builtPages(notBuilt: ReadonlySet<string> = PAGES_NOT_BUILT): string[] {
  return Object.keys(INTERNAL_PAGE_ROLES).filter((p) => !notBuilt.has(p));
}

/**
 * Named exemptions from the classifier (cicd-pipeline section 2): a bill enters quarantine only
 * through the beta hand-over sink, which is off on the end-to-end server.
 */
export const CLASSIFIER_EXEMPT: ReadonlySet<string> = new Set([
  "/internal/test-set/quarantine/{testBillId}",
]);

/** What a loaded page showed. */
export interface PageFacts {
  readonly noAccess: boolean;
  readonly notFound: boolean;
  readonly guardFailed: boolean;
}

/** Throws when a checked page answered No access, Not found or the fail-closed page. */
export function classifyPage(
  pattern: string,
  facts: PageFacts,
  exempt: ReadonlySet<string> = CLASSIFIER_EXEMPT,
): void {
  if (exempt.has(pattern)) return;
  if (facts.noAccess) throw new Error(`${pattern} answered "No access"`);
  if (facts.notFound) throw new Error(`${pattern} answered "Not found"`);
  if (facts.guardFailed) throw new Error(`${pattern} answered the fail-closed page`);
}

/** The area spec that covers each page (code-generation Step 49; NFR20.1). */
export type PageArea = "shell" | "rules" | "testset" | "quality" | "admin" | "support";

/** The area of a page: its spec is `tests/e2e/internal-ui/<area>.spec.ts`. */
export function areaOf(pattern: string): PageArea {
  if (pattern === SIGN_IN_PAGE || pattern === HOME_PAGE) return "shell";
  if (pattern.startsWith("/internal/rules/")) return "rules";
  if (pattern.startsWith("/internal/test-set/")) return "testset";
  if (pattern.startsWith("/internal/quality/")) return "quality";
  if (pattern.startsWith("/internal/admin/")) return "admin";
  if (pattern === "/internal/support") return "support";
  throw new Error(`${pattern} has no area spec`);
}

/** The pages of one area, in table order. */
export function areaPages(area: PageArea): string[] {
  return Object.keys(INTERNAL_PAGE_ROLES).filter((p) => areaOf(p) === area);
}

/**
 * The element each page draws once its own content has loaded (its happy path, Step 49). The
 * quarantine detail page is the named exemption: no quarantined bill exists end to end.
 */
export const PAGE_CONTENT: Readonly<Record<string, string>> = Object.freeze({
  [SIGN_IN_PAGE]: "sign-in",
  [HOME_PAGE]: "home",
  "/internal/rules/checks": "check-list",
  "/internal/rules/checks/{checkId}": "check-page",
  "/internal/rules/reference-items": "reference-items",
  "/internal/rules/catalogue": "catalogue",
  "/internal/rules/labelling-settings": "labelling-settings",
  "/internal/rules/changes": "change-list",
  "/internal/rules/changes/{changeId}": "change-page",
  "/internal/rules/overdue": "overdue",
  "/internal/rules/tools": "rule-tools",
  "/internal/test-set/bills": "test-bill-list",
  "/internal/test-set/labelling": "labelling-queue",
  "/internal/test-set/bills/new": "add-bill-page",
  "/internal/test-set/bills/{testBillId}": "test-bill-page",
  "/internal/test-set/bills/{testBillId}/identifier-check": "identifier-check-page",
  "/internal/test-set/bills/{testBillId}/label": "label-page",
  "/internal/test-set/bills/{testBillId}/reconcile": "reconcile-page",
  "/internal/test-set/bills/{testBillId}/withdraw": "withdraw-page",
  "/internal/test-set/withdrawals": "withdraw-by-code",
  "/internal/test-set/quarantine": "quarantine-list",
  "/internal/test-set/quarantine/{testBillId}": "redaction-page",
  "/internal/test-set/coverage": "coverage-page",
  "/internal/quality/runs": "run-list",
  "/internal/quality/runs/{runId}": "run-page",
  "/internal/quality/promotions": "promotion-list",
  "/internal/quality/promote/{checkId}": "promote-page",
  "/internal/quality/dashboard": "dashboard-page",
  "/internal/quality/exports": "export-page",
  "/internal/admin/accounts": "accounts-page",
  "/internal/admin/access-log": "access-log-page",
  "/internal/admin/residency": "residency-page",
  "/internal/support": "support-page",
});

/**
 * A synthetic account the page must refuse ("No access"), or null when every staff role may open it
 * (Home, support) or it runs no guard (sign-in). Throws when no account is refused but some role
 * is, so a new role never leaves a page without its No access case.
 */
export function refusedAccountFor(
  pattern: string,
  roles: Readonly<Record<string, readonly StaffRole[]>> = INTERNAL_PAGE_ROLES,
  accounts: readonly E2eAccount[] = E2E_STAFF_ACCOUNTS,
): E2eAccount | null {
  const row = roles[pattern];
  if (row === undefined) throw new Error(`${pattern} has no row in INTERNAL_PAGE_ROLES`);
  if (pattern === SIGN_IN_PAGE) return null;
  const refused = accounts.find((a) => !a.roles.some((r) => row.includes(r)));
  if (refused) return refused;
  const allRoles = new Set(accounts.flatMap((a) => a.roles));
  if ([...allRoles].every((r) => row.includes(r))) return null;
  throw new Error(`no synthetic account is refused by ${pattern}`);
}
