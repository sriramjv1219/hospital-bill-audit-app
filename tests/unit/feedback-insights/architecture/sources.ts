// Source-file helpers for the feedback-insights architecture checks (plan Step 22). They read
// source files only; nothing is imported or run.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(__dirname, "../../../..");
export const UNIT_DIR = path.join(ROOT, "units/feedback-insights");

/** Every `.ts`, `.tsx`, `.mjs` or `.js` file under `dir`, as absolute paths, sorted. */
export function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const full = path.join(at, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(full);
    }
  };
  walk(dir);
  return out.sort();
}

/** A file's text relative to the repository root. */
export const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join("/");

export const read = (file: string) => readFileSync(file, "utf8");

/** The text with block and line comments removed, keeping string literals intact. */
export function withoutComments(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
    } else if (ch === "/" && next === "/") {
      const end = text.indexOf("\n", i);
      i = end === -1 ? text.length : end;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== ch) j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

/** Every module specifier a file imports, re-exports or loads dynamically. */
export function importsOf(text: string): string[] {
  const code = withoutComments(text);
  const found = new Set<string>();
  const patterns = [
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) for (const m of code.matchAll(pattern)) found.add(m[1]);
  return [...found].sort();
}
