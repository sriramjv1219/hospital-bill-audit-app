// Checks the renderer's pinned packages (test-set-quality code-generation Step 15; security-design
// section 5): renderer/renderer.lock.json, renderer/package.json, renderer/package-lock.json, the
// root package.json and the installed packages all carry the same exact versions, and the only
// native module in the renderer's dependency tree is @napi-rs/canvas (with its platform builds).
// Usage: node scripts/renderer-lock.mjs        exits 1 and names each mismatch
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const read = (file) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
const lock = read("renderer/renderer.lock.json");
const rendererPackage = read("renderer/package.json");
const rendererLock = read("renderer/package-lock.json");
const rootPackage = read("package.json");
const problems = [];

for (const [name, version] of Object.entries(lock.packages)) {
  if (rendererPackage.dependencies?.[name] !== version)
    problems.push(
      `renderer/package.json pins ${name} at ${rendererPackage.dependencies?.[name]}, not ${version}`,
    );
  if (rendererLock.packages?.[`node_modules/${name}`]?.version !== version)
    problems.push(`renderer/package-lock.json has ${name} at another version than ${version}`);
  const rootVersion = rootPackage.dependencies?.[name] ?? rootPackage.devDependencies?.[name];
  if (rootVersion !== version)
    problems.push(`package.json pins ${name} at ${rootVersion}, not ${version}`);
  const installed = path.join(root, "node_modules", name, "package.json");
  if (!existsSync(installed)) problems.push(`${name} is not installed`);
  else if (JSON.parse(readFileSync(installed, "utf8")).version !== version)
    problems.push(`installed ${name} is not ${version}`);
}
const extra = Object.keys(rendererPackage.dependencies ?? {}).filter(
  (name) => !(name in lock.packages),
);
if (extra.length > 0)
  problems.push(`renderer/package.json has unpinned dependencies: ${extra.join(", ")}`);

// The renderer's dependency tree, from its own lockfile.
const treePackages = Object.keys(rendererLock.packages ?? {})
  .filter((key) => key.startsWith("node_modules/"))
  .map((key) => key.slice("node_modules/".length));
const allowedNative = (name) =>
  lock.nativeModules.some((allowed) => name === allowed || name.startsWith(`${allowed}-`));
for (const name of treePackages) {
  const entry = rendererLock.packages[`node_modules/${name}`];
  if (entry.hasInstallScript) problems.push(`${name} has an install script`);
  if (!allowedNative(name)) {
    const folder = path.join(root, "node_modules", name);
    if (existsSync(path.join(folder, "binding.gyp")))
      problems.push(`${name} builds a native module`);
    if (existsSync(folder) && hasNodeBinary(folder)) problems.push(`${name} ships a native module`);
  }
}

function hasNodeBinary(folder, depth = 0) {
  if (depth > 6) return false;
  for (const entry of readdirSync(folder)) {
    if (entry === "node_modules") continue;
    const full = path.join(folder, entry);
    const info = statSync(full);
    if (info.isDirectory() ? hasNodeBinary(full, depth + 1) : entry.endsWith(".node")) return true;
  }
  return false;
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`renderer-lock: ${problem}`);
  process.exitCode = 1;
} else {
  console.log(
    `renderer-lock: ${Object.keys(lock.packages).length} pinned packages match; ${treePackages.length} packages in the tree, native: ${lock.nativeModules.join(", ")}`,
  );
}
