// internal-ui code-generation Step 18 (R-13): the end-to-end page picker fails on a row no
// synthetic account meets, and the classifier fails on No access, Not found and the fail-closed
// page, except the named exemption.
import {
  accountFor,
  builtPages,
  CLASSIFIER_EXEMPT,
  classifyPage,
  E2E_STAFF_ACCOUNTS,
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
  it("checks sign-in, Home, the Group 2 rule and quality pages and the Group 3 test-set pages", () => {
    const built = builtPages();
    expect(built).toEqual(expect.arrayContaining([HOME_PAGE, SIGN_IN_PAGE]));
    expect(built).toContain("/internal/rules/changes/{changeId}");
    expect(built).toContain("/internal/quality/promote/{checkId}");
    expect(built).toContain("/internal/test-set/bills");
    expect(built).toContain("/internal/test-set/bills/{testBillId}/label");
    expect(built).not.toContain("/internal/quality/dashboard");
    expect(built).toHaveLength(2 + 12 + 12);
  });

  it("checks every page once nothing is left unbuilt", () => {
    expect(builtPages(new Set())).toHaveLength(Object.keys(INTERNAL_PAGE_ROLES).length);
    expect(PAGES_NOT_BUILT.size).toBe(Object.keys(INTERNAL_PAGE_ROLES).length - 2 - 12 - 12);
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
