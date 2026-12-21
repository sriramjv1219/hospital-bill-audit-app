// Step 50: the contracts stand-in for C8 stays importable only by its own tests until Step 64.
// No application, contracts, unit or script file imports it any more; the container wires the
// document-intake unit. Reads the source tree only.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SOURCE_DIRS = [
  "accuracy-runner",
  "app",
  "contracts",
  "infra",
  "reader",
  "renderer",
  "scripts",
  "text",
  "units",
];
const STAND_IN = "contracts/standins/documentIntake";
const SKIP = new Set(["node_modules", "dist", ".next"]);

function sourceFiles(dir: string): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return SKIP.has(entry.name) ? [] : sourceFiles(full);
    return /\.(ts|tsx|mts|mjs|js)$/.test(entry.name) ? [full] : [];
  });
}

/** Escapes every regular-expression special character, so the text matches only itself. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/** True when the text imports the stand-in module (static or dynamic import, or require). */
export function importsStandIn(text: string): boolean {
  const pattern = new RegExp(
    `(?:from\\s+|import\\s*\\(\\s*|require\\s*\\(\\s*)["'][^"']*${escapeRegExp(STAND_IN)}["']`,
  );
  return pattern.test(text);
}

describe("the document-intake stand-in's importers (Step 50)", () => {
  it("recognises the import forms it looks for", () => {
    expect(importsStandIn('import { X } from "@/contracts/standins/documentIntake";')).toBe(true);
    expect(
      importsStandIn('await import("../standins/../standins/contracts/standins/documentIntake")'),
    ).toBe(true);
    expect(importsStandIn('import { X } from "@/contracts/standins/documentIntakeOther";')).toBe(
      false,
    );
    expect(importsStandIn("// the stand-in contracts/standins/documentIntake.ts is gone")).toBe(
      false,
    );
  });

  it("escapes every special character in the module path", () => {
    expect(escapeRegExp("a.b*c\\d/e")).toBe("a\\.b\\*c\\\\d\\/e");
    expect(new RegExp(escapeRegExp("a.b")).test("axb")).toBe(false);
  });

  it("is imported by no source file outside the tests", () => {
    const importers = SOURCE_DIRS.flatMap((d) => sourceFiles(path.join(ROOT, d)))
      .filter((file) => importsStandIn(readFileSync(file, "utf8")))
      .map((file) => path.relative(ROOT, file));
    expect(importers).toEqual([]);
  });
});
