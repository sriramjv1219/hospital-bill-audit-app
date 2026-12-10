// Architecture: the four C1 route files stay dynamic (plan Step 23; NFR7.4, NFR13.1). With
// `cacheComponents` on, route handlers are dynamic by default; none may opt into a static or
// cached answer, because a family's report must never sit in a shared cache or a prebuilt page.
import { existsSync } from "node:fs";
import path from "node:path";
import { read, ROOT, withoutComments } from "./sources";

const C1_ROUTES: Record<string, string> = {
  "/report": "app/api/report/route.ts",
  "/first-look": "app/api/first-look/route.ts",
  "/findings/{findingId}/mark": "app/api/findings/[findingId]/mark/route.ts",
  "/letters/{letterType}": "app/api/letters/[letterType]/route.ts",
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

describe("the C1 route files are dynamic (NFR7.4)", () => {
  it.each(Object.entries(C1_ROUTES))("%s exists and only re-exports its handler", (route, file) => {
    const full = path.join(ROOT, file);
    expect(existsSync(full)).toBe(true);
    const code = withoutComments(read(full));
    expect(code).toContain(`FAMILY_API["${route}"]`);
    for (const pattern of STATIC_OPT_INS) expect(pattern.test(code)).toBe(false);
    const exports = [...code.matchAll(/export\s+const\s+(\w+)/g)].map((m) => m[1]);
    for (const name of exports) expect(["GET", "PUT", "POST", "DELETE"]).toContain(name);
  });

  it("the report route answers no-store from the family API table", () => {
    const api = read(path.join(ROOT, "contracts/standins/familyApi.ts"));
    expect(api).toMatch(/"\/report":\s*\{/);
    const boundary = read(path.join(ROOT, "contracts/server/routes/boundary.ts"));
    expect(boundary).toMatch(/no-store/);
  });
});
