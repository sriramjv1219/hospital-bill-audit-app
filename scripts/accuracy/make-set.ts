import "server-only";
import { mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { overlapsRepository, realPathOf } from "@/units/accuracy-runner/launcher/paths";
import { writeTestSet } from "@/scripts/synthetic-bills/testset/writer";

/*
 * `npm run accuracy:make-set -- --out <folder> --count <n> --seed <s>` (accuracy-runner plan
 * Step 11). Writes a set of made-up bills with the synthetic test-set generator. Every bill is
 * synthetic: nothing is read from anywhere but the generator's own inputs. The folder must not be
 * the repository, inside it or above it (security-design.md section 2.4), and it must be new or
 * empty, so a set is never mixed with other files.
 */

/** `accuracy:make-set` arguments: the new folder, the bill count and the seed (NFR7.3). */
export interface MakeSetArgs {
  readonly out: string;
  readonly count: number;
  readonly seed: number;
}

const INTEGER = /^(0|[1-9][0-9]*)$/;
/** The most bills one `accuracy:make-set` may make. */
export const MAX_COUNT = 10_000;

/** Parses the arguments; undefined when any is missing, repeated, unknown or out of range. */
export function parseMakeSetArgs(argv: readonly string[]): MakeSetArgs | undefined {
  const raw = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i];
    const value = argv[i + 1];
    if (!["--out", "--count", "--seed"].includes(name) || value === undefined || raw.has(name)) {
      return undefined;
    }
    raw.set(name, value);
  }
  const out = raw.get("--out");
  const count = raw.get("--count");
  const seed = raw.get("--seed");
  if (!out || !count || !seed || !INTEGER.test(count) || !INTEGER.test(seed)) return undefined;
  const n = Number(count);
  const s = Number(seed);
  if (n < 1 || n > MAX_COUNT || !Number.isSafeInteger(s)) return undefined;
  return { out, count: n, seed: s };
}

/** The made set and its bill IDs, or why it was refused (NFR7.3; security-design.md section 2.4). */
export type MakeSetOutcome =
  | { readonly ok: true; readonly folder: string; readonly testBillIds: readonly string[] }
  | { readonly ok: false; readonly reason: "bad-arguments" | "unsafe-path" | "not-empty" };

/**
 * The real path the folder will have: its parent must exist, and is resolved through links before
 * anything is created, so a folder in the repository is refused before it is made.
 */
async function plannedFolder(out: string): Promise<string | undefined> {
  const absolute = path.resolve(out);
  const existing = await realPathOf(absolute);
  if (existing) return existing;
  const parent = await realPathOf(path.dirname(absolute));
  return parent ? path.join(parent, path.basename(absolute)) : undefined;
}

/** Writes the set; refuses a folder that overlaps the repository or already holds files. */
export async function makeSet(argv: readonly string[], repoRoot: string): Promise<MakeSetOutcome> {
  const args = parseMakeSetArgs(argv);
  if (!args) return { ok: false, reason: "bad-arguments" };
  const folder = await plannedFolder(args.out);
  const repo = await realPathOf(repoRoot);
  if (!folder || !repo || overlapsRepository(folder, repo))
    return { ok: false, reason: "unsafe-path" };
  await mkdir(folder, { recursive: true });
  if ((await readdir(folder)).length > 0) return { ok: false, reason: "not-empty" };
  const testBillIds = await writeTestSet(folder, args.count, args.seed);
  return { ok: true, folder, testBillIds };
}

/* istanbul ignore next -- the command-line start, run by `npm run accuracy:make-set` only */
if (process.argv[1] && /make-set\.ts$/.test(process.argv[1])) {
  void makeSet(process.argv.slice(2), process.cwd()).then(
    (outcome) => {
      if (outcome.ok) {
        process.stdout.write(`wrote ${outcome.testBillIds.length} synthetic bills\n`);
      } else {
        process.stderr.write(`refused: ${outcome.reason}\n`);
        process.exitCode = 1;
      }
    },
    () => {
      process.stderr.write("refused: internal-error\n");
      process.exitCode = 1;
    },
  );
}
