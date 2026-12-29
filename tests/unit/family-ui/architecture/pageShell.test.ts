// family-ui code generation Step 18 (NFR7.3, NFR8.2, NFR11.1; security design section 2): the
// family pages read no cookie and import no unit but family-ui, no `loading.tsx` exists under
// app/, and the family layout is rendered per request (`connection()` with `instant = false`).
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../../..");
const APP = path.join(ROOT, "app");
const FAMILY = path.join(APP, "(family)");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}

const familySources = files(FAMILY).filter((f) => /\.(ts|tsx)$/.test(f));
const rel = (f: string) => path.relative(ROOT, f);

/** The `@/units/...` imports of a source text. */
export function unitImports(source: string): string[] {
  return [...source.matchAll(/from\s+["']@\/units\/([^"']+)["']/g)].map((m) => m[1]!);
}

/** True when a source text calls `cookies()` (from next/headers). */
export function callsCookies(source: string): boolean {
  return /\bcookies\s*\(/.test(source);
}

describe("app/(family)/", () => {
  it("has the layout, the error boundary and the pages", () => {
    const names = familySources.map(rel);
    expect(names).toEqual(
      expect.arrayContaining([
        "app/(family)/layout.tsx",
        "app/(family)/error.tsx",
        "app/(family)/page.tsx",
      ]),
    );
  });

  it.each(familySources.map((f) => [rel(f)]))(
    "%s reads no cookie and imports no unit but family-ui",
    (file) => {
      const source = readFileSync(path.join(ROOT, file), "utf8");
      expect(callsCookies(source)).toBe(false);
      for (const imported of unitImports(source)) expect(imported).toMatch(/^family-ui\//);
    },
  );

  it("the scan finds a cookie read and a foreign unit import (the scan works)", () => {
    const bad = `import { cookies } from "next/headers";\nimport { x } from "@/units/bill-analysis/views/views";\nconst c = await cookies();`;
    expect(callsCookies(bad)).toBe(true);
    expect(unitImports(bad)).toEqual(["bill-analysis/views/views"]);
    expect(
      unitImports(`import { FamilyFrame } from "@/units/family-ui/shell/FamilyFrame";`),
    ).toEqual(["family-ui/shell/FamilyFrame"]);
  });
});

describe("the family layout", () => {
  const layout = readFileSync(path.join(FAMILY, "layout.tsx"), "utf8");

  it("exports instant = false", () => {
    expect(layout).toMatch(/export const instant = false;/);
  });

  it("awaits connection() before rendering, outside any Suspense", () => {
    expect(layout).toMatch(/import \{ connection \} from "next\/server";/);
    const body = layout.slice(layout.indexOf("export default async function"));
    expect(body.indexOf("await connection();")).toBeGreaterThan(0);
    expect(body.indexOf("await connection();")).toBeLessThan(body.indexOf("return"));
    const code = layout.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/Suspense/);
  });

  it("draws the nonce provider, the store and the frame from the proxy's nonce header", () => {
    expect(layout).toMatch(/\(await headers\(\)\)\.get\(NONCE_HEADER\)/);
    for (const part of ["<NonceProvider", "<JourneyProvider>", "<FamilyFrame"])
      expect(layout).toContain(part);
  });

  it("holds no data: no fetch, no unit call, no use cache", () => {
    expect(layout).not.toMatch(/\bfetch\(|getContainer|use cache/);
  });
});

describe("app/", () => {
  it("has no loading.tsx anywhere (a loading boundary would let a static shell be prefetched)", () => {
    const loading = files(APP).filter((f) => /[\\/]loading\.(tsx|ts|jsx|js)$/.test(f));
    expect(loading.map(rel)).toEqual([]);
  });
});
