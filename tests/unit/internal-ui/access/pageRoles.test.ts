// internal-ui test (b) (BR1.7; NFR7.2; code-generation Step 15): each page's roles equal the union
// of the `x-roles` of the operations it calls; every page of the screen inventory has a row; the
// return-to check takes only internal pages.
import { readFileSync } from "node:fs";
import path from "node:path";
import { INTERNAL_PAGE_OPERATIONS } from "@/units/internal-ui/access/pageOperations";
import {
  ALL_STAFF_ROLES,
  HOME_PAGE,
  INTERNAL_PAGE_ROLES,
  PAGES_NOT_BUILT,
  pagePatternOf,
  pathOf,
  safeReturnTo,
  SIGN_IN_PAGE,
} from "@/units/internal-ui/access/pageRoles";

const document = JSON.parse(
  readFileSync(path.join(process.cwd(), "openapi/internal-api.json"), "utf8"),
) as { paths: Record<string, Record<string, { "x-roles"?: string[] }>> };

const rolesOf = (operation: string) => {
  const [method, apiPath] = operation.split(" ");
  return document.paths[apiPath!]?.[method!.toLowerCase()]?.["x-roles"];
};

/** The page paths of the functional spec's screen inventory (section 3). */
const INVENTORY = [
  "/internal/sign-in",
  "/internal",
  "/internal/rules/checks",
  "/internal/rules/checks/{checkId}",
  "/internal/rules/reference-items",
  "/internal/rules/catalogue",
  "/internal/rules/labelling-settings",
  "/internal/rules/changes",
  "/internal/rules/changes/{changeId}",
  "/internal/rules/overdue",
  "/internal/rules/tools",
  "/internal/test-set/bills",
  "/internal/test-set/labelling",
  "/internal/test-set/bills/new",
  "/internal/test-set/bills/{testBillId}",
  "/internal/test-set/bills/{testBillId}/identifier-check",
  "/internal/test-set/bills/{testBillId}/label",
  "/internal/test-set/bills/{testBillId}/reconcile",
  "/internal/test-set/bills/{testBillId}/withdraw",
  "/internal/test-set/withdrawals",
  "/internal/test-set/quarantine",
  "/internal/test-set/quarantine/{testBillId}",
  "/internal/test-set/coverage",
  "/internal/quality/runs",
  "/internal/quality/runs/{runId}",
  "/internal/quality/promotions",
  "/internal/quality/promote/{checkId}",
  "/internal/quality/dashboard",
  "/internal/quality/exports",
  "/internal/admin/accounts",
  "/internal/admin/access-log",
  "/internal/admin/residency",
  "/internal/support",
];

const guarded = Object.keys(INTERNAL_PAGE_ROLES).filter(
  (p) => p !== SIGN_IN_PAGE && p !== HOME_PAGE,
);

describe("test (b): page roles", () => {
  it("has exactly one row for every page of the screen inventory", () => {
    expect(Object.keys(INTERNAL_PAGE_ROLES).sort()).toEqual([...INVENTORY].sort());
    expect(Object.keys(INTERNAL_PAGE_OPERATIONS).sort()).toEqual([...INVENTORY].sort());
  });

  it("is frozen", () => {
    expect(Object.isFrozen(INTERNAL_PAGE_ROLES)).toBe(true);
    expect(Object.isFrozen(INTERNAL_PAGE_ROLES[HOME_PAGE])).toBe(true);
  });

  it("calls only documented operations", () => {
    const unknown = Object.values(INTERNAL_PAGE_OPERATIONS)
      .flat()
      .filter((op) => rolesOf(op) === undefined);
    expect(unknown).toEqual([]);
  });

  it.each(guarded.map((p) => [p]))("%s roles equal the union of its operations' x-roles", (p) => {
    const union = new Set(INTERNAL_PAGE_OPERATIONS[p]!.flatMap((op) => rolesOf(op) ?? []));
    expect([...INTERNAL_PAGE_ROLES[p]!].sort()).toEqual([...union].sort());
  });

  it("leaves sign-in unguarded and opens Home to every staff role", () => {
    expect(INTERNAL_PAGE_ROLES[SIGN_IN_PAGE]).toEqual([]);
    expect(INTERNAL_PAGE_ROLES[HOME_PAGE]).toEqual(ALL_STAFF_ROLES);
    expect(INTERNAL_PAGE_OPERATIONS[SIGN_IN_PAGE]).toEqual([]);
    expect(INTERNAL_PAGE_OPERATIONS[HOME_PAGE]).toEqual([]);
  });

  it("lists every page but sign-in, Home and the Group 2 and Group 3 pages as not built", () => {
    const group2 = [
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
    ];
    const group3 = guarded.filter((p) => p.startsWith("/internal/test-set/"));
    expect(group3).toHaveLength(12);
    for (const page of group2) expect(INTERNAL_PAGE_ROLES[page]).toBeDefined();
    expect([...PAGES_NOT_BUILT].sort()).toEqual(
      guarded.filter((p) => !group2.includes(p) && !group3.includes(p)).sort(),
    );
  });
});

describe("pagePatternOf", () => {
  it("finds the pattern of a concrete path", () => {
    expect(pagePatternOf("/internal/test-set/bills/tbl_A1/label")).toBe(
      "/internal/test-set/bills/{testBillId}/label",
    );
    expect(pagePatternOf("/internal")).toBe(HOME_PAGE);
  });

  it("prefers the literal page over a slot", () => {
    expect(pagePatternOf("/internal/test-set/bills/new")).toBe("/internal/test-set/bills/new");
  });

  it("answers undefined for unknown, non-internal or overlong paths", () => {
    expect(pagePatternOf("/internal/nope")).toBeUndefined();
    expect(pagePatternOf("/upload")).toBeUndefined();
    expect(pagePatternOf("/internal/rules/checks/a.b")).toBeUndefined();
    expect(pagePatternOf(`/internal/${"a".repeat(200)}`)).toBeUndefined();
  });
});

describe("safeReturnTo", () => {
  it("keeps an internal page", () => {
    expect(safeReturnTo("/internal/rules/checks/LOS-01")).toBe("/internal/rules/checks/LOS-01");
  });

  it.each([
    [undefined],
    [null],
    ["https://attacker.example/internal"],
    ["//attacker.example"],
    ["/internal/rules/checks?x=1"],
    ["/internal/rules/checks#x"],
    ["/internal/../upload"],
    ["/internal/rules%2Fchecks"],
    ["/internal\\rules"],
    ["/internal/sign-in"],
    ["/upload"],
    ["/internal/nope"],
  ])("sends %p to Home", (value) => {
    expect(safeReturnTo(value as string | undefined | null)).toBe(HOME_PAGE);
  });
});

describe("pathOf", () => {
  it("fills each slot", () => {
    expect(pathOf("/internal/quality/runs/{runId}", { runId: "run_1" })).toBe(
      "/internal/quality/runs/run_1",
    );
    expect(pathOf(HOME_PAGE)).toBe(HOME_PAGE);
  });

  it("refuses a missing or unsafe value", () => {
    expect(() => pathOf("/internal/quality/runs/{runId}")).toThrow("{runId}");
    expect(() => pathOf("/internal/quality/runs/{runId}", { runId: "../x" })).toThrow();
  });
});
