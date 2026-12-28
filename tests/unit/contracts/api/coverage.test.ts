// Wrapper coverage (security-design.md section 2): every handler exported from a route file
// under app/api is produced by the boundary wrapper, and every C1 path has a route file.
import { readdirSync } from "node:fs";
import path from "node:path";
import { isBoundaryHandler } from "@/contracts/server/routes/boundary";
import { FAMILY_API } from "@/contracts/standins/familyApi";

const APP_API = path.resolve(__dirname, "../../../../app/api");
const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

function routeFiles(): string[] {
  return readdirSync(APP_API, { recursive: true })
    .map(String)
    .filter((file) => path.basename(file) === "route.ts")
    .map((file) => path.join(APP_API, file));
}

/** `app/api/uploads/[fileId]/route.ts` gives `/uploads/{fileId}`. */
function openApiPath(file: string): string {
  const dir = path.dirname(path.relative(APP_API, file)).split(path.sep).join("/");
  return `/${dir}`.replace(/\[(\w+)\]/g, "{$1}");
}

describe("route wrapper coverage", () => {
  const files = routeFiles();

  it("finds the route files", () => {
    // 33 since session-privacy Step 26 added POST /api/beta-consent (CN-SP7).
    expect(files.length).toBe(33);
  });

  it.each(files.map((file) => [path.relative(APP_API, file), file]))(
    "%s exports only wrapped HTTP handlers",
    (_label, file) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const exported = require(file) as Record<string, unknown>;
      const names = Object.keys(exported);
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) {
        expect(HTTP_METHODS).toContain(name);
        expect(isBoundaryHandler(exported[name])).toBe(true);
      }
    },
  );

  it("has one route file per C1 path, exporting exactly that path's methods", () => {
    const byPath = new Map(files.map((file) => [openApiPath(file), file]));
    expect([...byPath.keys()].sort()).toEqual(Object.keys(FAMILY_API).sort());
    for (const [apiPath, methods] of Object.entries(FAMILY_API)) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const exported = require(byPath.get(apiPath)!) as Record<string, unknown>;
      expect(Object.keys(exported).sort()).toEqual(Object.keys(methods).sort());
    }
  });

  it("carries no session or case ID in any route path (US7.9)", () => {
    for (const apiPath of Object.keys(FAMILY_API)) {
      expect(apiPath).not.toMatch(/session[A-Z]?Id|caseId|\{session|\{case/i);
    }
  });
});
