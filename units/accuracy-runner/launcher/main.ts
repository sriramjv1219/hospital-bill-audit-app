import "server-only";
import { spawn } from "node:child_process";
import { readFile, readdir, rm } from "node:fs/promises";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { newId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import type { Result } from "@/contracts/types/errors";
import type { AccuracyCheckClasses } from "@/contracts/types/interfaces/units";
import type { AccuracyRunResult } from "@/contracts/types/shapes";
import { readVersioned } from "@/contracts/server/versioning/readVersioned";
import { sha256Hex, PARTIAL_SUFFIX } from "@/units/accuracy-runner/shared/files";
import { installFatalHandlers } from "@/units/accuracy-runner/shared/fatal";
import { registerAccuracyLabels } from "@/units/accuracy-runner/shared/logLabels";
import { MANIFEST_FILE } from "@/units/accuracy-runner/shared/manifest";
import type { ReasonCode } from "@/units/accuracy-runner/shared/reasons";
import { RUNS_DIR, cleanOutput } from "./cleanup";
import { DOCKERFILE, buildArgs, runArgs } from "./isolation";
import { realPathOf, safeFolder } from "./paths";
import { createBillAnalysisAccuracy } from "@/units/bill-analysis";
import { SummaryRunLog, classMapOf, printSummary } from "./summary";

/*
 * `npm run accuracy:run -- --test-set <folder> --snapshot <file> --out <folder> [--readers <n>]`
 * (plan Step 11; security-design.md sections 1, 2.4 and 5). On the Mac it:
 *   1. resolves the three paths to their real locations and refuses a test-set or output folder
 *      that is the repository, inside it or above it, including through a link;
 *   2. reads the commit and whether the checkout is clean, and refuses to build when the image's
 *      base Node version differs from `.nvmrc`;
 *   3. builds `accuracy-runner:<commit>`, runs the clean-up, creates `runs/<runId>/` and starts the
 *      container with the isolation arguments;
 *   4. accepts the result only when the container exited 0 or 2, the run log says `complete` and its
 *      own hash of `accuracy-result.json` equals the logged fingerprint; otherwise it deletes the
 *      result file and any `.partial` and exits 1;
 *   5. prints the summary, judging each check by its class from bill-analysis's `checkClasses`.
 * Every line it prints goes through the allow-list logger (NFR8.1).
 */

/** Runs a command with no shell; returns its exit code and standard output. */
export type CommandRunner = (
  command: string,
  args: readonly string[],
  options: { readonly cwd: string },
) => Promise<{ readonly code: number; readonly stdout: string }>;

/** The real command runner: no shell, standard error never read or printed (NFR8.1). */
export const runCommand: CommandRunner = (command, args, options) =>
  new Promise((resolve) => {
    const child = spawn(command, [...args], {
      cwd: options.cwd,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let stdout = "";
    child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.on("error", () => resolve({ code: 127, stdout: "" }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout }));
  });

/** What the launcher needs from the builder machine: the repository root and the command runner (replaced in tests; NFR8.1). */
export interface LauncherDeps {
  readonly repoRoot: string;
  readonly run: CommandRunner;
  /** The command for Docker; `docker` on the Mac. */
  readonly docker?: string;
  readonly newRunId?: () => string;
  /** Each check's class for the "stays in shadow" list (AC9.4.4, Q8 B); bill-analysis's by default. */
  readonly checkClasses?: () => Promise<Result<AccuracyCheckClasses>>;
  /** Told the run ID once it is made, so the top-level handlers can log it (section 8; R-03). */
  readonly onRunId?: (runId: string) => void;
}

const Args = z.strictObject({
  testSet: z.string().min(1),
  snapshot: z.string().min(1),
  out: z.string().min(1),
  readers: z.coerce.number().int().min(1).max(16).optional(),
});
type Args = z.output<typeof Args>;

/** Parses the launcher's arguments; undefined when any is missing, repeated or unknown. */
export function parseLauncherArgs(argv: readonly string[]): Args | undefined {
  const names: Record<string, keyof Args> = {
    "--test-set": "testSet",
    "--snapshot": "snapshot",
    "--out": "out",
    "--readers": "readers",
  };
  const raw: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = names[argv[i]];
    if (!name || argv[i + 1] === undefined || name in raw) return undefined;
    raw[name] = argv[i + 1];
  }
  const parsed = Args.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** Exit code 0: every bill was measured and the result file was written (NFR8.1; security-design.md section 5.2). */
export const EXIT_OK = 0;
/** Exit code 1: the run stopped, or no result file was written (NFR8.1). */
export const EXIT_FAILED = 1;
/** Exit code 2: the result file was written, but some bills were refused or not measured (NFR8.1). */
export const EXIT_SOME_REFUSED = 2;
const RESULT_FILE = "accuracy-result.json";
const RUN_LOG_FILE = "run-log.json";

function refuse(reasonCode: ReasonCode): number {
  log("accuracy.run.failed", { reasonCode });
  return EXIT_FAILED;
}

/** The Node version of every `FROM` line naming a Node image in the Dockerfile; [] if unreadable. */
export async function dockerfileNodeVersions(repoRoot: string): Promise<string[]> {
  let text: string;
  try {
    text = await readFile(path.join(repoRoot, DOCKERFILE), "utf8");
  } catch {
    return [];
  }
  return [...text.matchAll(/^FROM\s+\S*node:(\d+\.\d+\.\d+)\S*/gim)].map((m) => m[1]);
}

/** True when `.nvmrc` names one exact version and every Node base image in the Dockerfile has it. */
export async function nodeVersionMatches(repoRoot: string): Promise<boolean> {
  let nvmrc: string;
  try {
    nvmrc = (await readFile(path.join(repoRoot, ".nvmrc"), "utf8")).trim().replace(/^v/, "");
  } catch {
    return false;
  }
  if (!/^\d+\.\d+\.\d+$/.test(nvmrc)) return false;
  const versions = await dockerfileNodeVersions(repoRoot);
  return versions.length > 0 && versions.every((v) => v === nvmrc);
}

/** Reads the commit and whether the checkout is clean (NFR7.6). */
export async function gitState(
  repoRoot: string,
  run: CommandRunner,
): Promise<{ commit: string; clean: boolean } | undefined> {
  const head = await run("git", ["rev-parse", "HEAD"], { cwd: repoRoot });
  const commit = head.stdout.trim();
  if (head.code !== 0 || !/^[0-9a-f]{40}$/.test(commit)) return undefined;
  const status = await run("git", ["status", "--porcelain"], { cwd: repoRoot });
  if (status.code !== 0) return undefined;
  return { commit, clean: status.stdout.trim() === "" };
}

/** Deletes the result file and every `.partial` file of a run folder (section 5.2). */
export async function discardResult(runDir: string): Promise<void> {
  await rm(path.join(runDir, RESULT_FILE), { force: true });
  for (const dir of [runDir, path.join(runDir, "local-only")]) {
    let names: string[] = [];
    try {
      names = await readdir(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (name.endsWith(PARTIAL_SUFFIX)) await rm(path.join(dir, name), { force: true });
    }
  }
}

/**
 * Decides whether a finished container produced a result (section 5.2): exit 0 or 2, a complete
 * run log, and the launcher's own hash of the result file equal to the logged fingerprint.
 */
export async function acceptResult(
  runDir: string,
  exitCode: number,
): Promise<{ runLog: SummaryRunLog; result: AccuracyRunResult } | undefined> {
  if (exitCode !== EXIT_OK && exitCode !== EXIT_SOME_REFUSED) return undefined;
  try {
    const rawLog = JSON.parse(await readFile(path.join(runDir, RUN_LOG_FILE), "utf8"));
    if (rawLog?.complete !== true) return undefined;
    const runLog = SummaryRunLog.parse(rawLog);
    const bytes = await readFile(path.join(runDir, RESULT_FILE));
    if (!runLog.fingerprint || sha256Hex(bytes) !== runLog.fingerprint) return undefined;
    const result = readVersioned("accuracy-run-result", JSON.parse(bytes.toString("utf8")));
    return result.ok ? { runLog, result: result.value } : undefined;
  } catch {
    return undefined;
  }
}

/** bill-analysis's check classes, through its entry point (Q8 B); no reader is wired. */
export async function billAnalysisCheckClasses(): Promise<Result<AccuracyCheckClasses>> {
  const unit = createBillAnalysisAccuracy();
  return unit.ok ? unit.value.checkClasses() : unit;
}

/** Runs the launcher; returns its exit code. */
export async function launch(argv: readonly string[], deps: LauncherDeps): Promise<number> {
  registerAccuracyLabels();
  const args = parseLauncherArgs(argv);
  if (!args) return refuse("bad-arguments");

  // 1. Real paths; the test set and the output never in, at or above the repository.
  const testSet = await safeFolder(args.testSet, deps.repoRoot);
  const out = await safeFolder(args.out, deps.repoRoot);
  const snapshot = await realPathOf(args.snapshot);
  if (!testSet || !out) return refuse("unsafe-path");
  if (!snapshot || snapshot.includes(",")) return refuse("bad-snapshot");
  const classes = await (deps.checkClasses ?? billAnalysisCheckClasses)();
  if (!classes.ok) return refuse("internal-error");

  // 2. The commit, the clean flag and the Node version.
  const git = await gitState(deps.repoRoot, deps.run);
  if (!git) return refuse("build-failed");
  if (!(await nodeVersionMatches(deps.repoRoot))) return refuse("node-version-mismatch");

  // 3. Build, clean up, create the run folder and start the container.
  const docker = deps.docker ?? "docker";
  const built = await deps.run(docker, buildArgs(deps.repoRoot, git.commit), {
    cwd: deps.repoRoot,
  });
  if (built.code !== 0) return refuse("build-failed");
  let manifest: Uint8Array | undefined;
  try {
    manifest = new Uint8Array(await readFile(path.join(testSet, MANIFEST_FILE)));
  } catch {
    manifest = undefined;
  }
  const cleanup = await cleanOutput(out, manifest);
  log("accuracy.cleanup", {
    count: cleanup.partialsRemoved + cleanup.resultsRemoved + cleanup.billEntriesRemoved,
    ...(cleanup.skipped ? { reasonCode: cleanup.skipped } : {}),
  });
  const runId = (deps.newRunId ?? (() => newId("AccuracyRunId")))();
  deps.onRunId?.(runId);
  const runDir = path.join(out, RUNS_DIR, runId);
  await mkdir(runDir, { recursive: true });
  log("accuracy.run.started", { runId });
  const ran = await deps.run(
    docker,
    runArgs({
      testSet,
      snapshot,
      runDir,
      runId,
      commit: git.commit,
      clean: git.clean,
      ...(args.readers !== undefined ? { readers: args.readers } : {}),
    }),
    { cwd: deps.repoRoot },
  );

  // 4. Accept the result only on a clean finish with a matching fingerprint.
  const accepted = await acceptResult(runDir, ran.code);
  if (!accepted) {
    await discardResult(runDir);
    log("accuracy.run.failed", { runId, reasonCode: "result-rejected" });
    return EXIT_FAILED;
  }

  // 5. The summary.
  printSummary({
    runLog: accepted.runLog,
    result: accepted.result,
    classes: classMapOf(classes.value),
    resultPath: path.join(runDir, RESULT_FILE),
  });
  return ran.code;
}

/** The repository root: the folder holding this checkout's `.git`. */
export async function repositoryRoot(run: CommandRunner = runCommand): Promise<string | undefined> {
  const top = await run("git", ["rev-parse", "--show-toplevel"], { cwd: process.cwd() });
  const root = top.stdout.trim();
  return top.code === 0 && root ? root : undefined;
}

/* istanbul ignore next -- the command-line start, run by `npm run accuracy:run` only */
if (process.argv[1]?.endsWith(path.join("launcher", "main.ts"))) {
  // Registered first (security-design.md section 8; review R-03): an uncaught exception or an
  // unhandled rejection logs only `internal-error` and the run ID, then exits 1.
  const setRunId = installFatalHandlers();
  void (async () => {
    const repoRoot = await repositoryRoot();
    if (!repoRoot) {
      process.exitCode = refuse("build-failed");
      return;
    }
    process.exitCode = await launch(process.argv.slice(2), {
      repoRoot,
      run: runCommand,
      onRunId: setRunId,
    });
  })().catch(() => {
    log("accuracy.run.failed", { reasonCode: "internal-error" });
    process.exitCode = EXIT_FAILED;
  });
}
