import "server-only";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { StaffId } from "@/contracts/types/ids";
import { createFirstAccount } from "@/units/rules-access/setup/accounts";
import { runSnapshotExport } from "@/units/rules-access/setup/commands";
import { applyMigrations } from "@/units/rules-access/store/migrate";
import { PgAccessStore } from "@/units/rules-access/store/pgAccessStore";
import { PgRulesAccessStore } from "@/units/rules-access/store/pgStore";
import { overlapsRepository, realPathOf } from "@/units/accuracy-runner/launcher/paths";

/*
 * `npm run accuracy:snapshot -- --out <file>` (accuracy-runner plan Step 15, Q4 A and Q10 A): the
 * rule snapshot an accuracy run reads, made from rules-access's SYNTHETIC sample launch files on a
 * throwaway database. It
 *   1. starts the throwaway PostgreSQL with `scripts/rules-access/test-db.mjs up`;
 *   2. applies the migrations and loads the synthetic sample files with
 *      `scripts/rules-access/load-sample.ts` ("SYNTHETIC - NOT REAL DATA");
 *   3. creates the database's first ops account with the builder's set-up path (`createFirstAccount`,
 *      a made-up identity that can never sign in) and exports with the set-up command
 *      `runSnapshotExport` (CN-18; not a C13 operation), which refuses the launch profile, needs the
 *      ops role and writes its access-log entry, channel `command`, first;
 *   4. writes the file outside the repository, then stops the database (`test-db.mjs down`).
 * The throwaway database's password stays in the git-ignored connection file `test-db.mjs` writes and
 * the child process's environment; it is never printed. No real rule data is involved.
 */

/** The made-up identity of the throwaway database's only account: no provider knows it. */
export const SNAPSHOT_BUILDER = {
  displayName: "Synthetic accuracy snapshot builder",
  issuer: "https://synthetic-builder.invalid",
  subject: "synthetic-accuracy-snapshot",
} as const;

/** The written snapshot file and its size, or the step that failed (C13, CN-18). */
export type SnapshotOutcome =
  | { readonly ok: true; readonly file: string; readonly bytes: number }
  | {
      readonly ok: false;
      readonly reason:
        "bad-arguments" | "unsafe-path" | "database-failed" | "load-failed" | "export-failed";
    };

/** Parses `--out <file>`; undefined when it is missing, repeated or anything else is given. */
export function parseSnapshotArgs(argv: readonly string[]): { out: string } | undefined {
  return argv.length === 2 && argv[0] === "--out" && argv[1] ? { out: argv[1] } : undefined;
}

/**
 * The file's real path when its folder exists and the file is not in the repository (security-design
 * section 2.4). A file may sit beside the repository or beside the test set, which is why only the
 * file itself is checked, through its folder's real path: a link into the repository is refused.
 * An existing folder is refused, so the repository or a folder above it can never be the target.
 */
export async function safeOutFile(out: string, repoRoot: string): Promise<string | undefined> {
  const absolute = path.resolve(out);
  const folder = await realPathOf(path.dirname(absolute));
  const repo = await realPathOf(repoRoot);
  if (!folder || !repo) return undefined;
  const file = path.join(folder, path.basename(absolute));
  if (overlapsRepository(file, repo)) return undefined;
  const existing = await realPathOf(file);
  if (existing && (existing !== file || (await stat(existing)).isDirectory())) return undefined;
  return file;
}

/** Runs `load-sample.ts` against the database as its own command, as the builder would. */
export function loadSample(url: string, repoRoot: string): boolean {
  const run = spawnSync(
    path.join(repoRoot, "node_modules", ".bin", "tsx"),
    [
      "--conditions=react-server",
      "--import",
      "./scripts/lib/server-only-hook.mjs",
      "scripts/rules-access/load-sample.ts",
    ],
    {
      cwd: repoRoot,
      env: { ...process.env, RULES_ACCESS_SETUP_DATABASE_URL: url },
      stdio: ["ignore", "ignore", "ignore"],
      timeout: 10 * 60_000,
    },
  );
  return run.status === 0;
}

/** Steps 2 and 3 on a database that is already up: the file's bytes, or the step that failed. */
export async function exportFromDatabase(
  url: string,
  repoRoot: string,
): Promise<
  { ok: true; bytes: Uint8Array } | { ok: false; reason: "load-failed" | "export-failed" }
> {
  try {
    await applyMigrations(url);
  } catch {
    return { ok: false, reason: "load-failed" };
  }
  if (!loadSample(url, repoRoot)) return { ok: false, reason: "load-failed" };
  const store = new PgRulesAccessStore({ connectionString: url, max: 2 });
  const access = new PgAccessStore({ connectionString: url, max: 1 });
  try {
    const account = await createFirstAccount(access, SNAPSHOT_BUILDER);
    if (!account.ok) return { ok: false, reason: "export-failed" };
    const report = await runSnapshotExport(store, access, {
      staffId: account.value.staffId as StaffId,
    });
    return report.exitCode === 0 && report.bytes
      ? { ok: true, bytes: report.bytes }
      : { ok: false, reason: "export-failed" };
  } finally {
    await store.close();
    await access.close();
  }
}

/** Runs `node scripts/rules-access/test-db.mjs up|down`. */
function testDb(command: "up" | "down", repoRoot: string): boolean {
  const run = spawnSync(process.execPath, ["scripts/rules-access/test-db.mjs", command], {
    cwd: repoRoot,
    stdio: ["ignore", "ignore", "ignore"],
    timeout: 5 * 60_000,
  });
  return run.status === 0;
}

/** The connection string `test-db.mjs up` wrote; never printed. */
function testDbUrl(repoRoot: string): string | undefined {
  const file = path.join(repoRoot, ".rules-access-test-db.json");
  if (!existsSync(file)) return undefined;
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { url?: unknown };
  return typeof parsed.url === "string" ? parsed.url : undefined;
}

/** The whole command: up, migrate and load, export, write, down. */
export async function makeSnapshot(
  argv: readonly string[],
  repoRoot: string,
): Promise<SnapshotOutcome> {
  const args = parseSnapshotArgs(argv);
  if (!args) return { ok: false, reason: "bad-arguments" };
  const file = await safeOutFile(args.out, repoRoot);
  if (!file) return { ok: false, reason: "unsafe-path" };
  if (!testDb("up", repoRoot)) return { ok: false, reason: "database-failed" };
  try {
    const url = testDbUrl(repoRoot);
    if (!url) return { ok: false, reason: "database-failed" };
    const exported = await exportFromDatabase(url, repoRoot);
    if (!exported.ok) return exported;
    await writeFile(`${file}.partial`, exported.bytes);
    await rename(`${file}.partial`, file);
    return { ok: true, file, bytes: exported.bytes.length };
  } finally {
    testDb("down", repoRoot);
  }
}

/* istanbul ignore next -- the command-line start, run by `npm run accuracy:snapshot` only */
if (process.argv[1] && /accuracy\/snapshot\.ts$/.test(process.argv[1])) {
  void makeSnapshot(process.argv.slice(2), process.cwd()).then(
    (outcome) => {
      if (outcome.ok) {
        process.stdout.write(`accuracy:snapshot: wrote ${outcome.bytes} bytes\n`);
      } else {
        process.stderr.write(`accuracy:snapshot: refused: ${outcome.reason}\n`);
        process.exitCode = 1;
      }
    },
    () => {
      process.stderr.write("accuracy:snapshot: refused: internal-error\n");
      process.exitCode = 1;
    },
  );
}
