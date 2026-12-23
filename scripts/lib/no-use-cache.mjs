// Fails when a "use cache" directive appears in the internal pages or the internal-ui unit
// (internal-ui NFR8.1, security-design section 6): a staff page, its parts and the data it shows
// are never put in a shared cache, a prebuilt page or prefetched output. Run by `npm run lint`
// through `scripts/internal-ui/check-no-use-cache.mjs`.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/** The folders searched, relative to the repository root. */
export const SEARCHED = ["app/internal", "units/internal-ui", "components/ui"];

const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
// Any "use cache" directive form: "use cache", 'use cache: private', `use cache: remote` ...
const DIRECTIVE = /["'`]use cache(?::[^"'`]*)?["'`]/;

async function filesUnder(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const out = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(full)));
    else if (SOURCE.test(entry.name)) out.push(full);
  }
  return out;
}

/** Returns `path:line` for every line holding a "use cache" directive. */
export async function findUseCache(root, searched = SEARCHED) {
  const hits = [];
  for (const folder of searched) {
    for (const file of await filesUnder(path.join(root, folder))) {
      const lines = (await readFile(file, "utf8")).split("\n");
      lines.forEach((line, index) => {
        if (DIRECTIVE.test(line)) {
          hits.push(`${path.relative(root, file).split(path.sep).join("/")}:${index + 1}`);
        }
      });
    }
  }
  return hits;
}

/**
 * CLI entry: prints each hit and returns the exit code.
 * @param {readonly string[]} args
 * @param {{ root: string, log?: { error(text: string): void, log(text: string): void } }} options
 */
export async function main(args, { root, log = console }) {
  const searchRoot = args[0] ?? root;
  const hits = await findUseCache(searchRoot);
  for (const hit of hits) log.error(`check-no-use-cache: "use cache" found at ${hit}`);
  if (hits.length > 0) {
    log.error("check-no-use-cache: internal pages are rendered per request and never cached.");
    return 1;
  }
  log.log(`check-no-use-cache: no "use cache" under ${SEARCHED.join(", ")}.`);
  return 0;
}
