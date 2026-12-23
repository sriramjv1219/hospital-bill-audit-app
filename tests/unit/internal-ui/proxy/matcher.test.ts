// internal-ui code-generation Step 13 (security-design section 2): the proxy's `config.matcher`,
// compiled by Next's own matcher code, covers every internal page and leaves the internal API, the
// family pages and the static files alone.
import * as staticInfo from "next/dist/build/analysis/get-page-static-info";
import { config } from "@/proxy";
import { INTERNAL_PAGE_ROLES } from "@/units/internal-ui/access/pageRoles";

/** Next's own matcher compiler; its type declarations do not list it, so it is typed here. */
const { getMiddlewareMatchers } = staticInfo as unknown as {
  getMiddlewareMatchers: (
    matcher: readonly string[],
    nextConfig: { basePath: string; i18n: null },
  ) => { regexp: string }[];
};
const matchers = getMiddlewareMatchers(config.matcher, { basePath: "", i18n: null });
const regexps = matchers.map((m) => new RegExp(m.regexp));
const matches = (path: string) => regexps.some((r) => r.test(path));

/** A concrete path for a pattern, with a sample ID in each slot. */
const sample = (pattern: string) => pattern.replace(/\{\w+\}/g, "tbl_AAAAAAAAAAAAAAAAAAAAAA");

describe("proxy matcher", () => {
  it("compiles to one matcher per source", () => {
    expect(matchers).toHaveLength(2);
  });

  it.each(Object.keys(INTERNAL_PAGE_ROLES).map((p) => [sample(p)]))("covers %s", (path) => {
    expect(matches(path)).toBe(true);
  });

  it.each([["/internal"], ["/internal/"], ["/internal/x"], ["/internal/sign-in?returnTo=/x"]])(
    "covers %s",
    (path) => {
      expect(matches(path.split("?")[0]!)).toBe(true);
    },
  );

  it.each([
    ["/internal/api/x"],
    ["/internal/api/auth/sign-in"],
    ["/internal/api/test-bills/tbl_AAAAAAAAAAAAAAAAAAAAAA/label-draft"],
    ["/upload"],
    ["/"],
    ["/report"],
    ["/internalx"],
    ["/_next/static/chunks/main.js"],
    ["/api/uploads"],
  ])("leaves %s alone", (path) => {
    expect(matches(path)).toBe(false);
  });
});
