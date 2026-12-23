// internal-ui code-generation Step 18 (R-13): the end-to-end page picker fails on a row no
// synthetic account meets, and the classifier fails on No access, Not found and the fail-closed
// page, except the named exemption.
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  budgetFor,
  CHART_PAGE_BUDGET_BYTES,
  CHART_PAGES,
  largestScripts,
  PAGE_BUDGET_BYTES,
  smallTargets,
} from "@/tests/e2e/internal-ui/helpers/budget";
import {
  accountFor,
  areaOf,
  areaPages,
  builtPages,
  CLASSIFIER_EXEMPT,
  classifyPage,
  E2E_STAFF_ACCOUNTS,
  PAGE_CONTENT,
  refusedAccountFor,
  type PageArea,
} from "@/tests/e2e/internal-ui/helpers/pages";
import {
  HOME_PAGE,
  INTERNAL_PAGE_ROLES,
  PAGES_NOT_BUILT,
  SIGN_IN_PAGE,
} from "@/units/internal-ui/access/pageRoles";

const clean = { noAccess: false, notFound: false, guardFailed: false };

describe("accountFor", () => {
  it("loads sign-in signed out, Home as ops, support as support, admin pages as the admin", () => {
    expect(accountFor(SIGN_IN_PAGE)).toBeNull();
    expect(accountFor(HOME_PAGE)?.subject).toBe("synthetic-e2e-ops");
    expect(accountFor("/internal/support")?.subject).toBe("synthetic-e2e-support");
    expect(accountFor("/internal/rules/catalogue")?.subject).toBe("synthetic-e2e-admin");
    expect(accountFor("/internal/rules/labelling-settings")?.subject).toBe("synthetic-e2e-admin");
  });

  it("finds an account for every row of INTERNAL_PAGE_ROLES", () => {
    for (const pattern of Object.keys(INTERNAL_PAGE_ROLES)) {
      const account = accountFor(pattern);
      if (pattern === SIGN_IN_PAGE) continue;
      expect(account!.roles.some((r) => INTERNAL_PAGE_ROLES[pattern]!.includes(r))).toBe(true);
    }
  });

  it("fails on a row no account meets", () => {
    expect(() => accountFor("/p", { "/p": [] }, E2E_STAFF_ACCOUNTS)).toThrow(
      "no synthetic account",
    );
    expect(() => accountFor("/p", { "/p": ["domain-admin"] }, [E2E_STAFF_ACCOUNTS[0]!])).toThrow(
      "no synthetic account",
    );
  });

  it("fails on a page with no row", () => {
    expect(() => accountFor("/internal/nope")).toThrow("no row");
  });

  it("has the three synthetic accounts", () => {
    expect(E2E_STAFF_ACCOUNTS.map((a) => a.roles)).toEqual([
      ["ops"],
      ["support"],
      ["ops", "domain-admin"],
    ]);
    for (const a of E2E_STAFF_ACCOUNTS) expect(a.subject).toMatch(/^synthetic-e2e-/);
  });
});

describe("builtPages", () => {
  it("checks every page of the table since Group 4 (Step 47)", () => {
    const built = builtPages();
    expect(built).toEqual(Object.keys(INTERNAL_PAGE_ROLES));
    expect(built).toContain("/internal/quality/dashboard");
    expect(built).toContain("/internal/quality/runs/{runId}");
    expect(built).toContain("/internal/admin/accounts");
    expect(built).toContain("/internal/support");
    expect(built).toHaveLength(2 + 12 + 12 + 7);
  });

  it("leaves out only what is passed as not built", () => {
    expect(builtPages(new Set(["/internal/support"]))).not.toContain("/internal/support");
    expect(PAGES_NOT_BUILT.size).toBe(0);
  });
});

describe("classifyPage", () => {
  it("passes a page that drew its own content", () => {
    expect(() => classifyPage(HOME_PAGE, clean)).not.toThrow();
  });

  it.each([
    [{ ...clean, noAccess: true }, "No access"],
    [{ ...clean, notFound: true }, "Not found"],
    [{ ...clean, guardFailed: true }, "fail-closed"],
  ])("fails on %p", (facts, message) => {
    expect(() => classifyPage(HOME_PAGE, facts)).toThrow(message);
  });

  it("exempts only the named quarantine page", () => {
    expect([...CLASSIFIER_EXEMPT]).toEqual(["/internal/test-set/quarantine/{testBillId}"]);
    expect(() =>
      classifyPage("/internal/test-set/quarantine/{testBillId}", { ...clean, notFound: true }),
    ).not.toThrow();
  });
});

describe("per-area page cases (Step 49)", () => {
  const AREAS: PageArea[] = ["shell", "rules", "testset", "quality", "admin", "support"];

  it("puts every page in exactly one area, each with its content marker", () => {
    const all = AREAS.flatMap((a) => areaPages(a));
    expect([...all].sort()).toEqual(Object.keys(INTERNAL_PAGE_ROLES).sort());
    for (const pattern of all) expect(PAGE_CONTENT[pattern]).toMatch(/^[a-z-]+$/);
    expect(areaOf("/internal/admin/residency")).toBe("admin");
    expect(() => areaOf("/internal/elsewhere")).toThrow("no area spec");
  });

  it("has a spec per area that registers its page cases", () => {
    for (const area of AREAS) {
      const spec = readFileSync(
        path.join(process.cwd(), "tests/e2e/internal-ui", `${area}.spec.ts`),
        "utf8",
      );
      expect(spec).toContain(`pageCases("${area}")`);
    }
  });

  it("picks a refused account for every guarded page that some role may not open", () => {
    expect(refusedAccountFor("/internal/admin/accounts")?.subject).toBe("synthetic-e2e-support");
    expect(refusedAccountFor("/internal/rules/catalogue")?.subject).toBe("synthetic-e2e-ops");
    expect(refusedAccountFor(SIGN_IN_PAGE)).toBeNull();
    expect(refusedAccountFor(HOME_PAGE)).toBeNull();
    expect(refusedAccountFor("/internal/support")).toBeNull();
    const withCase = Object.keys(INTERNAL_PAGE_ROLES).filter((p) => refusedAccountFor(p));
    expect(withCase).toHaveLength(Object.keys(INTERNAL_PAGE_ROLES).length - 3);
  });

  it("refuses to leave a page without a No access case when no account is refused", () => {
    const roles = { "/internal/x": ["ops"] as const };
    const accounts = [
      { displayName: "A", subject: "synthetic-e2e-a", roles: ["ops", "support"] as const },
    ];
    expect(() => refusedAccountFor("/internal/x", roles, accounts)).toThrow("no synthetic account");
    expect(() => refusedAccountFor("/internal/none")).toThrow("no row");
  });
});

describe("page budget and layout rules (Step 48)", () => {
  it("allows 300 KB, and 500 KB on the two chart pages only", () => {
    expect(PAGE_BUDGET_BYTES).toBe(307_200);
    expect(CHART_PAGE_BUDGET_BYTES).toBe(512_000);
    expect([...CHART_PAGES].sort()).toEqual([
      "/internal/quality/dashboard",
      "/internal/quality/runs/{runId}",
    ]);
    expect(budgetFor("/internal/quality/dashboard")).toBe(CHART_PAGE_BUDGET_BYTES);
    expect(budgetFor("/internal/quality/runs")).toBe(PAGE_BUDGET_BYTES);
  });

  it("names the five largest scripts in a failure", () => {
    const scripts = [1, 9, 3, 7, 5, 8].map((b) => ({
      url: `/_next/static/chunks/c${b}.js`,
      bytes: b,
    }));
    expect(largestScripts(scripts)).toBe("c9.js (9), c8.js (8), c7.js (7), c5.js (5), c3.js (3)");
  });

  it("lists controls under 44 x 44, inline links excepted", () => {
    expect(
      smallTargets([
        { what: "button a", width: 44, height: 44, inline: false },
        { what: "button b", width: 43.6, height: 44, inline: false },
        { what: "link c", width: 40, height: 20, inline: false },
        { what: "link d", width: 40, height: 20, inline: true },
      ]),
    ).toEqual(["link c 40x20"]);
  });
});
