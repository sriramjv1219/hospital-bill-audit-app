import "server-only";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { log } from "@/contracts/server/log/logger";
import { billFiles } from "@/scripts/synthetic-bills/testset/bill";
import { registerAccuracyLabels } from "@/units/accuracy-runner/shared/logLabels";
import { BUILD_INFO_PATH, readBuildInfo } from "./model/buildInfo";
import { AccuracyReaderPool, DEFAULT_POOL_SIZE } from "./reading/pool";
import { EXIT_FAILED, runAccuracy, type ReaderHandle, type RunPaths } from "./run";
import { READER_LOCK_PATH, READER_NODE_MODULES } from "./testset/modelLock";
import { SNAPSHOT_PATH } from "./testset/snapshot";

/*
 * The runner's container entry point (accuracy-runner plan Step 9; security-design.md section 1).
 * It takes only the run ID, the commit, the clean flag and, when the launcher sets it, the number of
 * reader processes (NFR7.8); everything else is fixed by the image. The reader processes are the
 * in-container reader, `/nodejs/bin/node /reader/src/main.ts`, on the production-synthetic tier:
 * this build never reads real bills (NFR9.1). A top-level handler turns any uncaught error into
 * `internal-error` with the run ID only (NFR8.1).
 */

/** The container's fixed places (security-design.md section 1). */
export const CONTAINER_PATHS: RunPaths = {
  testSet: "/test-set",
  snapshot: SNAPSHOT_PATH,
  out: "/out",
  readerTmp: "/reader-tmp",
  readerLock: READER_LOCK_PATH,
  readerModules: READER_NODE_MODULES,
};

/** The reader's command in the image: the distroless Node (security-design.md section 1). */
export const READER_COMMAND = "/nodejs/bin/node";
/** The reader's arguments in the image: its entry file under the read-only `/reader` (NFR7.8). */
export const READER_ARGS = ["/reader/src/main.ts"] as const;

const RunArgs = z.strictObject({
  runId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  clean: z.enum(["true", "false"]),
  readers: z.coerce.number().int().min(1).max(16).optional(),
});
/** The runner's checked arguments: run ID, code commit, clean flag and optional reader count (NFR9.1). */
export type RunArgs = z.output<typeof RunArgs>;

/** Parses `--run-id <id> --commit <sha> --clean <true|false> [--readers <n>]`; undefined if bad. */
export function parseRunArgs(argv: readonly string[]): RunArgs | undefined {
  const names: Record<string, string> = {
    "--run-id": "runId",
    "--commit": "commit",
    "--clean": "clean",
    "--readers": "readers",
  };
  const raw: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = names[argv[i]];
    if (!name || argv[i + 1] === undefined || name in raw) return undefined;
    raw[name] = argv[i + 1];
  }
  const parsed = RunArgs.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

const LockReaders = z.object({
  readers: z
    .array(
      z.object({
        name: z.string().regex(/^[a-z0-9.-]{1,64}$/),
        version: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
      }),
    )
    .min(1),
});

/** Starts the in-container reader pool, named and versioned from the reader's lock file. */
export function containerReader(
  size: number,
  lockPath: string = READER_LOCK_PATH,
): (scratchRoot: string) => Promise<ReaderHandle | undefined> {
  return async (scratchRoot) => {
    let readers: { name: string; version: string }[];
    try {
      const lock = LockReaders.safeParse(JSON.parse(await readFile(lockPath, "utf8")));
      if (!lock.success) return undefined;
      readers = lock.data.readers.map((r) => ({ name: r.name, version: r.version }));
    } catch {
      return undefined;
    }
    const pool = new AccuracyReaderPool({
      command: READER_COMMAND,
      args: READER_ARGS,
      name: readers.map((r) => r.name).join("+"),
      scratchRoot,
      size,
    });
    const started = await pool.start();
    if (!started.ok) {
      pool.stop();
      return undefined;
    }
    return {
      setup: { engine: pool, readers: readers.map((r) => r.name), tier: "production-synthetic" },
      readers,
      replacements: () => pool.replacements,
      stop: () => pool.stop(),
    };
  };
}

/** Runs the container entry point; returns the exit code. */
export async function main(
  argv: readonly string[],
  buildInfoPath: string = BUILD_INFO_PATH,
): Promise<number> {
  registerAccuracyLabels();
  const args = parseRunArgs(argv);
  if (!args) {
    log("accuracy.run.failed", { reasonCode: "internal-error" });
    return EXIT_FAILED;
  }
  try {
    const buildInfo = await readBuildInfo(buildInfoPath);
    if (!buildInfo) {
      log("accuracy.run.failed", { runId: args.runId, reasonCode: "internal-error" });
      return EXIT_FAILED;
    }
    return await runAccuracy({
      runId: args.runId,
      commit: args.commit,
      clean: args.clean === "true",
      paths: CONTAINER_PATHS,
      buildInfo,
      regenerate: billFiles,
      startReader: containerReader(args.readers ?? DEFAULT_POOL_SIZE),
    });
  } catch {
    log("accuracy.run.failed", { runId: args.runId, reasonCode: "internal-error" });
    return EXIT_FAILED;
  }
}
