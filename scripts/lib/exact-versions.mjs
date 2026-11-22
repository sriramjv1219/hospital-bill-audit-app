// Exact-version check for runtime dependencies (TS-6, NFR7.9).
// Runtime dependencies (`dependencies`, and `optionalDependencies`, which also ship)
// must name one exact version, such as "4.6.7". Development tools may keep caret
// ranges; the committed lockfile holds them in place.
import { readFile } from "node:fs/promises";

/** Fields of package.json whose entries are runtime dependencies. */
export const RUNTIME_DEPENDENCY_FIELDS = ["dependencies", "optionalDependencies"];

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const URL_LIKE = /^(?:[a-z][a-z0-9+.-]*:|\.{0,2}\/|[\w.-]+\/[\w.-]+(?:#.*)?$)/i;
const RANGE_LIKE = /[<>=|*\s]|(?:^|\.)[xX](?:\.|$)|^\d+(?:\.\d+)?$/;

/**
 * Names why a version specifier is not exact, or returns null when it is exact.
 * @param {unknown} spec
 * @returns {null | "caret" | "tilde" | "range" | "url" | "tag" | "not-a-string"}
 */
export function classifyVersionSpec(spec) {
  if (typeof spec !== "string") return "not-a-string";
  const value = spec.trim();
  if (EXACT_VERSION.test(value) && value === spec) return null;
  if (value.startsWith("^")) return "caret";
  if (value.startsWith("~")) return "tilde";
  if (URL_LIKE.test(value)) return "url";
  if (value === "" || RANGE_LIKE.test(value)) return "range";
  return "tag";
}

/**
 * Lists every runtime dependency whose version is not exact.
 * @param {Record<string, unknown>} pkg parsed package.json
 * @returns {{ field: string, name: string, spec: unknown, problem: string }[]}
 */
export function findInexactRuntimeVersions(pkg) {
  if (pkg === null || typeof pkg !== "object" || Array.isArray(pkg)) {
    throw new TypeError("package.json must hold a JSON object");
  }
  const problems = [];
  for (const field of RUNTIME_DEPENDENCY_FIELDS) {
    const entries = pkg[field];
    if (entries === undefined) continue;
    if (entries === null || typeof entries !== "object" || Array.isArray(entries)) {
      problems.push({ field, name: "(field)", spec: entries, problem: "not-an-object" });
      continue;
    }
    for (const [name, spec] of Object.entries(entries)) {
      const problem = classifyVersionSpec(spec);
      if (problem) problems.push({ field, name, spec, problem });
    }
  }
  return problems;
}

/**
 * Command-line entry: checks the package.json at `argv[0]` (default ./package.json).
 * @param {string[]} argv
 * @param {{ log: (msg: string) => void, error: (msg: string) => void }} [out]
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, out = console) {
  const file = argv[0] ?? "package.json";
  let pkg;
  try {
    pkg = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    out.error(`check-exact-versions: cannot read ${file}: ${error.message}`);
    return 2;
  }
  let problems;
  try {
    problems = findInexactRuntimeVersions(pkg);
  } catch (error) {
    out.error(`check-exact-versions: ${error.message}`);
    return 2;
  }
  if (problems.length === 0) {
    out.log("check-exact-versions: every runtime dependency names an exact version.");
    return 0;
  }
  for (const p of problems) {
    out.error(
      `check-exact-versions: ${p.field}.${p.name} = ${JSON.stringify(p.spec)} is not an exact version (${p.problem}).`,
    );
  }
  out.error(
    "check-exact-versions: runtime dependencies must use one exact version (TS-6, NFR7.9).",
  );
  return 1;
}
