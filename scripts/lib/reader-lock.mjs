// The reader lock's pinned-file list (bill-analysis TS-8, NFR16.1; plan Step 11): every program
// and model file the reader process loads, with its SHA-256, which the reader checks at start-up.
// Native canvas binaries differ by platform and are pinned by version and lockfile integrity
// instead (npm ci verifies them).
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/** Which files of which packages are pinned. */
export const LOCKED_PATTERNS = [
  {
    package: "pdfjs-dist",
    include: [/^legacy\/build\/pdf\.mjs$/, /^legacy\/build\/pdf\.worker\.mjs$/, /^package\.json$/],
  },
  { package: "tesseract.js", include: [/^src\/.*\.js$/, /^package\.json$/] },
  {
    package: "tesseract.js-core",
    include: [/^tesseract-core.*\.(js|wasm)$/, /^index\.js$/, /^package\.json$/],
  },
  {
    package: "@tesseract.js-data/eng",
    include: [/^4\.0\.0_best_int\/eng\.traineddata\.gz$/, /^package\.json$/],
  },
  { package: "@napi-rs/canvas", include: [/^index\.js$/, /^package\.json$/] },
];

async function listFiles(dir, prefix = "") {
  const out = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (entry.name === "node_modules") continue;
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listFiles(path.join(dir, entry.name), relative)));
    else out.push(relative);
  }
  return out;
}

/** The pinned files with their SHA-256, from the packages installed under `nodeModules`. */
export async function lockedFiles(nodeModules) {
  const files = [];
  for (const { package: name, include } of LOCKED_PATTERNS) {
    const dir = path.join(nodeModules, name);
    for (const file of await listFiles(dir)) {
      if (!include.some((pattern) => pattern.test(file))) continue;
      const sha256 = createHash("sha256")
        .update(await readFile(path.join(dir, file)))
        .digest("hex");
      files.push({ package: name, path: file, sha256 });
    }
  }
  return files;
}
