// Writes openapi/family-api.json (C1) and openapi/internal-api.json (C2) from the zod
// schemas, or with --check regenerates them into a temporary folder and fails when the
// committed documents differ (TS-2). Run through `npm run openapi:generate` and
// `npm run openapi:check`, which load it with tsx under the react-server condition.
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildDocuments } from "./openapi/build";

/** Where the committed documents live. */
export const OPENAPI_DIR = path.resolve(__dirname, "..", "openapi");

interface Output {
  log(text: string): void;
  error(text: string): void;
}

/** Writes every document into `dir`; returns the file names written. */
export async function writeDocuments(dir: string): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  const documents = buildDocuments();
  for (const [name, text] of Object.entries(documents)) {
    await writeFile(path.join(dir, name), text);
  }
  return Object.keys(documents);
}

/** The committed documents that differ from freshly generated ones (missing counts as different). */
export async function differingDocuments(committedDir: string): Promise<string[]> {
  const fresh = await mkdtemp(path.join(os.tmpdir(), "hbc-openapi-"));
  try {
    const names = await writeDocuments(fresh);
    const differing: string[] = [];
    for (const name of names) {
      const generated = await readFile(path.join(fresh, name), "utf8");
      const committed = await readFile(path.join(committedDir, name), "utf8").catch(() => null);
      if (committed !== generated) differing.push(name);
    }
    return differing;
  } finally {
    await rm(fresh, { recursive: true, force: true });
  }
}

/** The script's entry point; returns the exit code. */
export async function main(
  args: readonly string[],
  out: Output = console,
  dir: string = OPENAPI_DIR,
): Promise<number> {
  if (args.includes("--check")) {
    const differing = await differingDocuments(dir);
    if (differing.length === 0) {
      out.log("OpenAPI documents match the schemas.");
      return 0;
    }
    for (const name of differing) {
      out.error(`openapi/${name} differs from the schemas. Run: npm run openapi:generate`);
    }
    return 1;
  }
  const written = await writeDocuments(dir);
  out.log(`Wrote ${written.map((name) => `openapi/${name}`).join(", ")}.`);
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    () => {
      console.error("OpenAPI generation failed.");
      process.exit(1);
    },
  );
}
