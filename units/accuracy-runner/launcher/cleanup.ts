import { lstat, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { PARTIAL_SUFFIX, writeCanonicalJson } from "@/units/accuracy-runner/shared/files";
import { readManifest } from "@/units/accuracy-runner/shared/manifest";

/*
 * The launcher's clean-up at the start of each run, on the Mac, before the container starts
 * (security-design.md sections 5.2 and 5.4; NFR8.2). The container sees only its own run folder, so
 * this is done here.
 *
 * 1. Left-over files: every `.partial` file under `runs/*` and `runs/*\/local-only/` is deleted, and so
 *    is the `accuracy-result.json` of any earlier run whose run log is missing or not complete.
 * 2. Pruning: the manifest is checked with the shared strict schema. If it is bad, pruning is skipped
 *    with `prune-skipped-bad-manifest` (the run then stops in the container with `bad-manifest`).
 *    Otherwise every older detailed report loses the entries of bills no longer in the manifest, and
 *    is rewritten through a temporary name and a rename. A report that cannot be read is deleted, so
 *    a withdrawn bill's content never outlives its withdrawal.
 *
 * File names only: the launcher imports nothing from the runner (plan Step 1).
 */

/** The run folders' parent, inside the output folder. */
export const RUNS_DIR = "runs";
const RESULT_FILE = "accuracy-result.json";
const RUN_LOG_FILE = "run-log.json";
const LOCAL_ONLY_DIR = "local-only";
const DETAIL_REPORT_FILE = "detail-report.json";

/** What the clean-up did; counts only. */
export interface CleanupReport {
  readonly partialsRemoved: number;
  readonly resultsRemoved: number;
  readonly reportsPruned: number;
  readonly reportsRemoved: number;
  readonly billEntriesRemoved: number;
  /** Set when pruning was skipped because the manifest is bad. */
  readonly skipped?: "prune-skipped-bad-manifest";
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await lstat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await lstat(p)).isFile();
  } catch {
    return false;
  }
}

/** The run folders under `outDir/runs`, sorted; links and files there are left alone. */
export async function runFolders(outDir: string): Promise<string[]> {
  const runs = path.join(outDir, RUNS_DIR);
  if (!(await isDirectory(runs))) return [];
  const out: string[] = [];
  for (const name of (await readdir(runs)).sort()) {
    if (await isDirectory(path.join(runs, name))) out.push(path.join(runs, name));
  }
  return out;
}

/** True when `run-log.json` in `runDir` is a regular file whose `complete` is `true`. */
export async function runIsComplete(runDir: string): Promise<boolean> {
  const file = path.join(runDir, RUN_LOG_FILE);
  if (!(await isFile(file))) return false;
  try {
    const log = JSON.parse(await readFile(file, "utf8")) as { complete?: unknown };
    return log.complete === true;
  } catch {
    return false;
  }
}

async function removePartials(dir: string): Promise<number> {
  if (!(await isDirectory(dir))) return 0;
  let removed = 0;
  for (const name of await readdir(dir)) {
    const file = path.join(dir, name);
    if (name.endsWith(PARTIAL_SUFFIX) && (await isFile(file))) {
      await rm(file, { force: true });
      removed += 1;
    }
  }
  return removed;
}

/** Step 1: left-over `.partial` files and result files of incomplete runs. */
export async function removeLeftovers(
  outDir: string,
): Promise<{ partialsRemoved: number; resultsRemoved: number }> {
  let partialsRemoved = 0;
  let resultsRemoved = 0;
  for (const run of await runFolders(outDir)) {
    partialsRemoved += await removePartials(run);
    partialsRemoved += await removePartials(path.join(run, LOCAL_ONLY_DIR));
    const result = path.join(run, RESULT_FILE);
    if ((await isFile(result)) && !(await runIsComplete(run))) {
      await rm(result, { force: true });
      resultsRemoved += 1;
    }
  }
  return { partialsRemoved, resultsRemoved };
}

/** Step 2: prunes the detailed reports of bills no longer in the manifest. */
export async function pruneReports(
  outDir: string,
  manifestBytes: Uint8Array | undefined,
): Promise<
  Pick<CleanupReport, "reportsPruned" | "reportsRemoved" | "billEntriesRemoved" | "skipped">
> {
  const read = manifestBytes ? readManifest(manifestBytes) : undefined;
  if (!read || !read.ok) {
    return {
      reportsPruned: 0,
      reportsRemoved: 0,
      billEntriesRemoved: 0,
      skipped: "prune-skipped-bad-manifest",
    };
  }
  const listed = new Set(read.manifest.testBillIds);
  let reportsPruned = 0;
  let reportsRemoved = 0;
  let billEntriesRemoved = 0;
  for (const run of await runFolders(outDir)) {
    const file = path.join(run, LOCAL_ONLY_DIR, DETAIL_REPORT_FILE);
    if (!(await isFile(file))) continue;
    let report: { bills?: unknown };
    try {
      report = JSON.parse(await readFile(file, "utf8")) as { bills?: unknown };
      if (!Array.isArray(report.bills)) throw new Error("no bills");
    } catch {
      await rm(file, { force: true });
      reportsRemoved += 1;
      continue;
    }
    const bills = report.bills as { testBillId?: unknown }[];
    const kept = bills.filter((b) => typeof b.testBillId === "string" && listed.has(b.testBillId));
    if (kept.length === bills.length) continue;
    billEntriesRemoved += bills.length - kept.length;
    await writeCanonicalJson(file, { ...report, bills: kept });
    reportsPruned += 1;
  }
  return { reportsPruned, reportsRemoved, billEntriesRemoved };
}

/** Both clean-up steps, in order (section 5.4). */
export async function cleanOutput(
  outDir: string,
  manifestBytes: Uint8Array | undefined,
): Promise<CleanupReport> {
  const leftovers = await removeLeftovers(outDir);
  const pruned = await pruneReports(outDir, manifestBytes);
  return { ...leftovers, ...pruned };
}
