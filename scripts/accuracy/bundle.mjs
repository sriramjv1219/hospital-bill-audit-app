#!/usr/bin/env node
// Bundles the accuracy runner for its image (accuracy-runner plan Step 14; cicd-pipeline.md
// section 4). Run in the image's `runner-build` stage from the repository root:
//   node scripts/accuracy/bundle.mjs --out <folder> --commit <40-hex commit>
// It writes three files into <folder>:
//   runner.mjs      units/accuracy-runner/runner/start.ts and everything it imports, as one file;
//   generator.mjs   the synthetic test-set generator (scripts/synthetic-bills/testset/), as one file;
//   build-info.json the commit, the bill-analysis check-logic digest and GENERATOR_VERSION.
// `server-only` resolves exactly as scripts/lib/server-only-resolve.mjs resolves it under
// `--conditions=react-server`: to Next.js's empty marker module. esbuild is a build-time
// devDependency only; nothing it writes is fetched at run time (NFR7.8, NFR16.1).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { digestOf, logicFiles } from "../lib/logic-digest.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MARKER = "next/dist/compiled/server-only";

/** The esbuild entry points and their output names. */
export const ENTRIES = {
  runner: "units/accuracy-runner/runner/start.ts",
  generator: "scripts/synthetic-bills/testset/writer.ts",
};

/** The esbuild plugin that resolves `server-only` as the react-server condition does. */
export const serverOnlyPlugin = {
  name: "server-only",
  setup(build) {
    build.onResolve({ filter: /^server-only$/ }, (args) =>
      build.resolve(`${MARKER}/empty.js`, { kind: args.kind, resolveDir: ROOT }),
    );
  },
};

/** The generator version string, read from its source without running it. */
export async function generatorVersion(root = ROOT) {
  const text = await readFile(
    path.join(root, "scripts/synthetic-bills/testset/version.ts"),
    "utf8",
  );
  const match = /export const GENERATOR_VERSION = "([A-Za-z0-9._-]{1,64})";/.exec(text);
  if (!match) throw new Error("GENERATOR_VERSION not found");
  return match[1];
}

/** The build information written beside the bundles (NFR7.6, NFR16.1). */
export async function buildInfo(commit, root = ROOT) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("commit must be 40 hex characters");
  return {
    schemaVersion: 1,
    commit,
    checkLogicDigest: digestOf(await logicFiles(root)),
    generatorVersion: await generatorVersion(root),
  };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!["--out", "--commit"].includes(argv[i]) || argv[i + 1] === undefined) return undefined;
    out[argv[i].slice(2)] = argv[i + 1];
  }
  return out.out && out.commit ? out : undefined;
}

/** Bundles the runner and the generator into `--out` and writes `build-info.json` with `--commit` (NFR9.1). */
export async function main(argv) {
  const args = parseArgs(argv);
  if (!args) {
    process.stderr.write("usage: bundle.mjs --out <folder> --commit <sha>\n");
    return 1;
  }
  const { build } = await import("esbuild");
  await mkdir(args.out, { recursive: true });
  for (const [name, entry] of Object.entries(ENTRIES)) {
    await build({
      absWorkingDir: ROOT,
      entryPoints: [entry],
      outfile: path.join(args.out, `${name}.mjs`),
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node24",
      conditions: ["react-server"],
      tsconfig: path.join(ROOT, "tsconfig.json"),
      plugins: [serverOnlyPlugin],
      // Lets bundled CommonJS dependencies call require() for Node's own modules.
      banner: {
        js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);',
      },
      legalComments: "none",
      logLevel: "warning",
    });
  }
  const info = await buildInfo(args.commit);
  await writeFile(path.join(args.out, "build-info.json"), `${JSON.stringify(info, null, 2)}\n`);
  return 0;
}

/* istanbul ignore next -- the command-line start, run in the image build only */
if (process.argv[1] && /bundle\.mjs$/.test(process.argv[1])) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    () => (process.exitCode = 1),
  );
}
