// Writes (`--write`) or checks (default) the pinned-file list of reader/reader-image.lock.json
// against the installed reader packages (bill-analysis TS-8). Usage: node scripts/reader-lock.mjs [--write]
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { lockedFiles } from "./lib/reader-lock.mjs";

const root = path.resolve(import.meta.dirname, "..");
const lockPath = path.join(root, "reader/reader-image.lock.json");
const lock = JSON.parse(await readFile(lockPath, "utf8"));
const files = await lockedFiles(path.join(root, "node_modules"));
if (process.argv.includes("--write")) {
  lock.files = files;
  await writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  console.log(`reader-lock: wrote ${files.length} pinned files`);
} else if (JSON.stringify(lock.files) !== JSON.stringify(files)) {
  console.error(
    "reader-lock: reader/reader-image.lock.json does not match the installed reader packages",
  );
  process.exitCode = 1;
} else {
  console.log(`reader-lock: ${files.length} pinned files match`);
}
