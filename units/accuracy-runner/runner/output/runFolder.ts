import "server-only";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { AccuracyRunResult as AccuracyRunResultType } from "@/contracts/types/shapes";
import { AccuracyRunResult } from "@/contracts/server/schemas/shapes";
import { sha256Hex, writeCanonicalJson, type RenameFn } from "@/units/accuracy-runner/shared/files";
import { failingPath } from "@/units/accuracy-runner/shared/schemaPath";
import { DetailReport, RunLog } from "@/units/accuracy-runner/runner/model/runLog";

/*
 * The run folder and its three files (security-design.md sections 5.1 and 5.2; NFR7.4, NFR7.5,
 * NFR8.2):
 *
 *   accuracy-result.json      the C5 result file: the only file carried off
 *   run-log.json              run facts, counts, reason codes, fingerprint; written last
 *   local-only/detail-report.json
 *
 * Every file is written as canonical JSON through a temporary name and a rename. The result object
 * is checked against the shared `AccuracyRunResult` schema first; if it fails, no file is written
 * and the reason is `invalid-result` with the failing field's path.
 */

/** The result file the builder carries, in the run folder (contract C5). */
export const RESULT_FILE = "accuracy-result.json";
/** The run log, beside the result file (NFR8.2). */
export const RUN_LOG_FILE = "run-log.json";
/** The folder of what is never carried off the builder machine (section 5.4). */
export const LOCAL_ONLY_DIR = "local-only";
/** The detailed report, in the local-only folder (section 5.4). */
export const DETAIL_REPORT_FILE = "detail-report.json";

/** The written result file with its fingerprint, or `invalid-result` with the failing field (contract C5). */
export type ResultWrite =
  | { readonly ok: true; readonly fingerprint: string; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: "invalid-result"; readonly path: string };

/**
 * Checks `result` against the shared schema (NFR7.4), writes it to `accuracy-result.json` and
 * returns the SHA-256 fingerprint of the exact bytes written (NFR7.5).
 */
export async function writeResultFile(
  runDir: string,
  result: unknown,
  rename?: RenameFn,
): Promise<ResultWrite> {
  const checked = AccuracyRunResult.safeParse(result);
  if (!checked.success) {
    return { ok: false, reason: "invalid-result", path: failingPath(checked.error) };
  }
  const value: AccuracyRunResultType = checked.data;
  const bytes = await writeCanonicalJson(path.join(runDir, RESULT_FILE), value, rename);
  return { ok: true, fingerprint: sha256Hex(bytes), bytes };
}

/** Writes the detailed report under `local-only/` only (NFR8.2); it never reaches the result file. */
export async function writeDetailReport(runDir: string, report: DetailReport): Promise<void> {
  const dir = path.join(runDir, LOCAL_ONLY_DIR);
  await mkdir(dir, { recursive: true });
  await writeCanonicalJson(path.join(dir, DETAIL_REPORT_FILE), DetailReport.parse(report));
}

/** Writes the run log, checked against its strict schema; always the last file of a run (5.2). */
export async function writeRunLog(runDir: string, log: RunLog): Promise<void> {
  await writeCanonicalJson(path.join(runDir, RUN_LOG_FILE), RunLog.parse(log));
}
