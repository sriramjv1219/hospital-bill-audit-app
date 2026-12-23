// CN-IU12 (internal-ui code-generation Step 20): the sign-in and step-up return path takes the
// internal pages with IDs in their paths (a check, a change, a test bill) and still refuses
// anything else. Synthetic IDs only.
import { safeReturnPath } from "@/units/rules-access/auth/oidc";

describe("safeReturnPath", () => {
  it.each([
    "/internal",
    "/internal/rules/checks",
    "/internal/rules/checks/chk_los-01",
    "/internal/rules/changes/chg_AAAAAAAAAAAAAAAAAAAAAA",
    "/internal/quality/promote/chk_los-01",
    "/internal/test-set/bills/tbl_AAAAAAAAAAAAAAAAAAAAAA/label",
  ])("keeps the internal page %s", (path) => {
    expect(safeReturnPath(path)).toBe(path);
  });

  it.each([
    null,
    undefined,
    "",
    "/",
    "https://example.test/internal",
    "//example.test/internal",
    "/internal/",
    "/internal//rules",
    "/internal/../admin",
    "/internal/rules?x=1",
    "/internal/rules#top",
    "/internal/a/b/c/d/e",
    "/internal/api",
    "/internal/api/auth/sign-in",
    "/internal\\rules",
    `/internal/${"a".repeat(65)}`,
    `/internal/${"a".repeat(40)}/${"b".repeat(40)}`,
  ])("sends %p back to Home", (path) => {
    expect(safeReturnPath(path as string | null | undefined)).toBe("/internal");
  });
});
