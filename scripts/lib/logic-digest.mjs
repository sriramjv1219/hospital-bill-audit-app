// The check-logic digest (bill-analysis Infrastructure Design section 1.1): a SHA-256 over the
// sorted "path sha256" lines of every source file of the parsers, the bill model, the checks,
// the check definitions and the analysis settings, and of findings-report's grouping (BR2), money
// (BR3), classing (BR4.3) and routing (BR6) modules (findings-report cicd-pipeline section 1.1,
// R-04), plus everything else on the FindingClassifier's path that changes what the accuracy
// runner scores (code review R-02): the shared screening steps (input check, wording-free
// withholding and the category, BR1.2, BR1.4, BR2.6, with each check's default category in
// build/screening/defaultCategories.ts), the line index (line order, case-total bills), the
// classifier itself, and the contracts vocabulary, whose CATEGORIES order breaks ties between
// categories (Step 29, founder decision 2). The wording profiles are not listed: they hold wording
// only, so a wording-only edit is not a rules change (Step 29, founder decision 1).
// These paths hold source files only, no tests or fixtures. The release workflow
// and the offline accuracy runner both compute it with this module, so the two digests are made
// the same way. A change to any listed file needs a new approved accuracy run before a real-bill
// release.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/** What the digest covers, relative to the repository root. */
export const LOGIC_PATHS = [
  "units/bill-analysis/parse",
  "units/bill-analysis/builder",
  "units/bill-analysis/corrections",
  "units/bill-analysis/checks",
  "units/bill-analysis/model/settings.ts",
  "units/findings-report/build/grouping",
  "units/findings-report/build/money",
  "units/findings-report/build/classing",
  "units/findings-report/build/routing",
  "units/findings-report/build/screening",
  "units/findings-report/build/lineIndex.ts",
  "units/findings-report/classifier",
  "contracts/server/vocabulary/vocabulary.ts",
  // CATEGORIES moved here with change note CN-IU6 (internal-ui NFR Design R-12); the server file
  // above re-exports it and stays listed.
  "contracts/shared/library/vocabulary.ts",
];

const SOURCE = /\.(ts|tsx|mjs|js|json)$/;

async function filesUnder(root, relative) {
  const full = path.join(root, relative);
  let entries;
  try {
    entries = await readdir(full, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOTDIR") return SOURCE.test(relative) ? [relative] : [];
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const out = [];
  for (const entry of entries) {
    const child = `${relative}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await filesUnder(root, child)));
    else if (SOURCE.test(entry.name)) out.push(child);
  }
  return out;
}

/** The covered files with their SHA-256, sorted by path. */
export async function logicFiles(root, paths = LOGIC_PATHS) {
  const files = (await Promise.all(paths.map((p) => filesUnder(root, p)))).flat().sort();
  return Promise.all(
    files.map(async (file) => ({
      path: file,
      sha256: createHash("sha256")
        .update(await readFile(path.join(root, file)))
        .digest("hex"),
    })),
  );
}

/** The digest over the sorted pairs. */
export function digestOf(files) {
  const lines = files.map((f) => `${f.path} ${f.sha256}\n`).join("");
  return createHash("sha256").update(lines).digest("hex");
}

export async function main(argv, out = console, root = process.cwd()) {
  const files = await logicFiles(root);
  const digest = digestOf(files);
  if (argv.includes("--list")) for (const f of files) out.log(`${f.sha256}  ${f.path}`);
  out.log(digest);
  return 0;
}
