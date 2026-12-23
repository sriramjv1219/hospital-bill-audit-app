import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { LOGIC_PATHS, logicFiles } from "@/scripts/lib/logic-digest.mjs";

// internal-ui NFR Design R-12: the file that defines CATEGORIES (whose order breaks ties between
// categories) must stay in the check-logic digest wherever it lives.

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(name) ? [full] : [];
  });
}

const root = process.cwd();

describe("check-logic digest paths", () => {
  const definers = ["contracts", "units"]
    .flatMap((dir) => sourceFiles(path.join(root, dir)))
    .filter((file) => /export const CATEGORIES\s*=/.test(readFileSync(file, "utf8")))
    .map((file) => path.relative(root, file).split(path.sep).join("/"));

  it("exactly one file defines CATEGORIES, the shared vocabulary", () => {
    expect(definers).toEqual(["contracts/shared/library/vocabulary.ts"]);
  });

  it("that file is listed in LOGIC_PATHS", () => {
    for (const file of definers) {
      expect(LOGIC_PATHS.some((p: string) => file === p || file.startsWith(`${p}/`))).toBe(true);
    }
  });

  it("the digest's file list includes it and the server re-export", async () => {
    const listed = (await logicFiles(root)).map((f: { path: string }) => f.path);
    expect(listed).toContain("contracts/shared/library/vocabulary.ts");
    expect(listed).toContain("contracts/server/vocabulary/vocabulary.ts");
  });

  it("the shared formatters are not in the digest (Step 4 changes no digest)", () => {
    expect(LOGIC_PATHS.some((p: string) => p.startsWith("contracts/shared/format"))).toBe(false);
    expect(LOGIC_PATHS.some((p: string) => p.startsWith("units/findings-report/format"))).toBe(
      false,
    );
  });
});
