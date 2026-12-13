// Architecture: the feedback route files stay dynamic (plan Step 22; NFR7.4; team.md "a user's
// bill data or findings never go into a shared cache, a prebuilt page or prefetched output"). The
// four routes (rate, clear rating, plan, insurance interest) live in three route files. With
// `cacheComponents` on, route handlers are dynamic by default; none may opt into a static or cached
// answer. The checks read source files only.
import { existsSync } from "node:fs";
import path from "node:path";
import { read, ROOT, withoutComments } from "./sources";

const ROUTE_FILES: Record<string, { file: string; methods: readonly string[] }> = {
  "/findings/{findingId}/rating": {
    file: "app/api/findings/[findingId]/rating/route.ts",
    methods: ["PUT", "DELETE"],
  },
  "/plan": { file: "app/api/plan/route.ts", methods: ["PUT"] },
  "/insurance-interest": { file: "app/api/insurance-interest/route.ts", methods: ["POST"] },
};

const STATIC_OPT_INS = [
  /export\s+const\s+dynamic\b/,
  /export\s+const\s+revalidate\b/,
  /export\s+const\s+fetchCache\b/,
  /export\s+(async\s+)?function\s+generateStaticParams\b/,
  /["']use cache(:\s*[a-z]+)?["']/,
  /force-static/,
  /\bunstable_cache\b/,
  /\bcacheLife\b/,
  /\bcacheTag\b/,
];

describe("the feedback route files are dynamic (NFR7.4)", () => {
  it("cover the four feedback routes", () => {
    const methods = Object.values(ROUTE_FILES).flatMap((r) => r.methods);
    expect(methods).toHaveLength(4);
  });

  it.each(Object.entries(ROUTE_FILES))(
    "%s exists, re-exports only its handlers and opts into no static answer",
    (route, { file, methods }) => {
      const full = path.join(ROOT, file);
      expect(existsSync(full)).toBe(true);
      const code = withoutComments(read(full));
      expect(code).toContain(`FAMILY_API["${route}"]`);
      for (const pattern of STATIC_OPT_INS) expect(pattern.test(code)).toBe(false);
      const exports = [...code.matchAll(/export\s+const\s+(\w+)/g)].map((m) => m[1]);
      expect(exports.sort()).toEqual([...methods].sort());
    },
  );

  it("the family API answers no-store from the shared boundary", () => {
    const boundary = read(path.join(ROOT, "contracts/server/routes/boundary.ts"));
    expect(boundary).toMatch(/no-store/);
  });

  it("the unit itself holds no cache directive", () => {
    const facade = withoutComments(
      read(path.join(ROOT, "units/feedback-insights/facade/feedbackInsightsUnit.ts")),
    );
    for (const pattern of STATIC_OPT_INS) expect(pattern.test(facade)).toBe(false);
  });
});
