import "server-only";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import type { TestBillId } from "@/contracts/types/ids";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { log } from "@/contracts/server/log/logger";
import { canonicalJson } from "@/scripts/lib/canonical-json";
import { createBillAnalysisAccuracy, type AccuracyReaderSetup } from "@/units/bill-analysis";
import { MANIFEST_FILE, readManifest } from "@/units/accuracy-runner/shared/manifest";
import { sha256Hex, type RenameFn } from "@/units/accuracy-runner/shared/files";
import type { ReasonCode } from "@/units/accuracy-runner/shared/reasons";
import type { BuildInfo } from "./model/buildInfo";
import { RunLog, type RunLogBill } from "./model/runLog";
import { writeDetailReport, writeResultFile, writeRunLog } from "./output/runFolder";
import { readBill } from "./reading/readBill";
import { runFigures, type AdmittedBill } from "./scoring/figures";
import { labelledLineCount, scoreBillLines } from "./scoring/lines";
import { billDir, listedBills, readBillFiles } from "./testset/billFiles";
import { checkModelFiles } from "./testset/modelLock";
import { pathForThrown, reasonForThrown } from "./output/safeOutput";
import { proveSynthetic, type Regenerate } from "./testset/proof";
import { loadSnapshot } from "./testset/snapshot";

/*
 * One accuracy run (accuracy-runner plan Step 9; security-design.md sections 1 to 8). In order:
 * the folders under `/reader-tmp` and the model checksums; the snapshot, then the manifest; then
 * each listed bill in sorted order: the synthetic proof, the input checks, the reading and the
 * checks on its LabelledBill. Then the detailed report, the result file (checked against the shared
 * C5 schema) and its fingerprint, and the run log last, with `complete: true`. A failure before the
 * end writes the run log with `complete: false` and its reason, and no result file. Exit codes: 0
 * when every bill was scored, 2 when some were refused or failed, 1 for a failed run.
 */

/** Where the run reads and writes (security-design.md section 1). */
export interface RunPaths {
  readonly testSet: string;
  readonly snapshot: string;
  /** The run folder, mounted writable at `/out`: the launcher's `runs/<runId>/` (section 1). */
  readonly out: string;
  /** The memory-backed scratch folder (`/reader-tmp`). */
  readonly readerTmp: string;
  readonly readerLock: string;
  readonly readerModules: string;
}

/** The reader the run reads with: the gateway setup and the readers' names and versions. */
export interface ReaderHandle {
  readonly setup: AccuracyReaderSetup;
  readonly readers: readonly { readonly name: string; readonly version: string }[];
  replacements(): number;
  stop(): void;
}

/** One run's settings and the folders it reads and writes (security-design.md section 1; contract C5). */
export interface RunOptions {
  readonly runId: string;
  readonly commit: string;
  readonly clean: boolean;
  readonly paths: RunPaths;
  readonly buildInfo: BuildInfo;
  readonly regenerate: Regenerate;
  /** Starts the reader, with its scratch folders under `scratchRoot`. */
  readonly startReader: (scratchRoot: string) => Promise<ReaderHandle | undefined>;
  readonly now?: () => Date;
  /** Replaces the rename of the result file (tests of an interrupted run). */
  readonly renameResult?: RenameFn;
}

/** Exit code 0: every bill was measured (NFR8.1). */
export const EXIT_OK = 0;
/** Exit code 1: the run stopped and wrote no result file (NFR8.1). */
export const EXIT_FAILED = 1;
/** Exit code 2: the result file was written, with some bills refused or not measured (NFR8.1). */
export const EXIT_SOME_REFUSED = 2;

const FIELD_PATH = /^[A-Za-z0-9_.[\]()-]{1,200}$/;
const safePath = (p: string | undefined) => (p && FIELD_PATH.test(p) ? { path: p } : {});

/** The version label of the model checksum set: `models-` and 16 hex characters of its SHA-256. */
export function modelVersionOf(checksums: Readonly<Record<string, string>>): string {
  return `models-${sha256Hex(new TextEncoder().encode(canonicalJson(checksums))).slice(0, 16)}`;
}

/** The run log's state, filled as the run goes. */
class RunState {
  readonly startedAt: Date;
  manifestSha?: string;
  billsListed = 0;
  modelChecksums: Record<string, string> = {};
  snapshot?: RuleSnapshot;
  reader?: { readerName: string; readerVersion: string; promptOrModelVersion: string };
  serviceApproved?: boolean;
  bills: RunLogBill[] = [];
  regenerationMs = 0;
  readingMs = 0;
  pagesRead = 0;
  replacements = 0;
  notMeasured: RunLog["notMeasured"] = [];
  features?: RunLog["features"];

  constructor(
    readonly options: RunOptions,
    readonly now: () => Date,
  ) {
    this.startedAt = now();
  }

  log(complete: { fingerprint: string } | { failure: ReasonCode; failurePath?: string }): RunLog {
    const endedAt = this.now();
    const totalMs = Math.max(0, endedAt.getTime() - this.startedAt.getTime());
    const reasons: Partial<Record<ReasonCode, number>> = {};
    for (const bill of this.bills) {
      if (bill.reason) reasons[bill.reason] = (reasons[bill.reason] ?? 0) + 1;
    }
    const count = (outcome: RunLogBill["outcome"]) =>
      this.bills.filter((b) => b.outcome === outcome).length;
    const refused = count("refused");
    const done = "fingerprint" in complete;
    return {
      schemaVersion: 1,
      runId: this.options.runId,
      startedAt: this.startedAt.toISOString(),
      endedAt: endedAt.toISOString(),
      commit: this.options.commit,
      imageId: `accuracy-runner:${this.options.buildInfo.commit}`,
      clean: this.options.clean,
      manifest: {
        ...(this.manifestSha ? { sha256: this.manifestSha } : {}),
        billsListed: this.billsListed,
      },
      reader: { ...(this.reader ?? {}), modelChecksums: this.modelChecksums },
      ...(this.serviceApproved !== undefined ? { serviceApproved: this.serviceApproved } : {}),
      rules: {
        ...(this.snapshot ? { ruleLibraryVersion: this.snapshot.ruleLibraryVersion } : {}),
        referenceDataVersions: { ...(this.snapshot?.referenceDataVersions ?? {}) },
      },
      checkLogicDigest: this.options.buildInfo.checkLogicDigest,
      generatorVersion: this.options.buildInfo.generatorVersion,
      counts: {
        listed: this.billsListed,
        admitted: this.bills.length - refused,
        scored: count("scored"),
        refused,
        failed: count("reader-failed") + count("checks-failed"),
        macFilesSkipped: this.bills.reduce((s, b) => s + b.macFilesSkipped, 0),
      },
      reasons,
      bills: this.bills,
      notMeasured: this.notMeasured,
      features:
        this.features ??
        (Object.fromEntries(
          ["lakh-crore-grouping", "table-across-pages", "handwritten-note", "drug-line"].map(
            (f) => [f, { correct: 0, total: 0, fraction: 0, measured: false }],
          ),
        ) as RunLog["features"]),
      timing: {
        totalMs,
        regenerationMs: Math.round(this.regenerationMs),
        readingMs: Math.round(this.readingMs),
        pagesRead: this.pagesRead,
        pagesPerMinute:
          this.readingMs > 0
            ? Math.round((this.pagesRead * 60_000 * 100) / this.readingMs) / 100
            : 0,
      },
      readerReplacements: this.replacements,
      ...(done
        ? { fingerprint: complete.fingerprint, complete: true }
        : {
            failure: complete.failure,
            ...(complete.failurePath && FIELD_PATH.test(complete.failurePath)
              ? { failurePath: complete.failurePath }
              : {}),
            complete: false,
          }),
    };
  }
}

/** Writes the run log of a failed run, logs the reason and returns exit code 1. */
async function stop(state: RunState, runDir: string, failure: ReasonCode, failurePath?: string) {
  await writeRunLog(runDir, state.log({ failure, ...(failurePath ? { failurePath } : {}) }));
  log("accuracy.run.failed", { runId: state.options.runId, reasonCode: failure });
  return EXIT_FAILED;
}

/** A listed test-bill ID for a log line; the logger checks its form again (NFR8.1). */
const logId = (id: string) => id as TestBillId;

const elapsed = (from: number) => performance.now() - from;

/**
 * Runs one accuracy run; returns its exit code. Any uncaught error ends the run with its reason
 * code only (`internal-error` unless it is a `RunFailure`), never its message (NFR8.1).
 */
export async function runAccuracy(options: RunOptions): Promise<number> {
  const now = options.now ?? (() => new Date());
  const state = new RunState(options, now);
  const runDir = options.paths.out;
  await mkdir(runDir, { recursive: true });
  log("accuracy.run.started", { runId: options.runId });
  try {
    return await steps(options, state, runDir);
  } catch (thrown) {
    try {
      return await stop(state, runDir, reasonForThrown(thrown), pathForThrown(thrown));
    } catch {
      log("accuracy.run.failed", { runId: options.runId, reasonCode: "internal-error" });
      return EXIT_FAILED;
    }
  }
}

/** The working folders under `/reader-tmp` that the image's folder values name (section 1). */
export const WORKING_FOLDERS = ["tmp", "home", "cache", "cache/npm"] as const;

async function steps(options: RunOptions, state: RunState, runDir: string): Promise<number> {
  const { paths } = options;

  // 0. The code commit the launcher passed must be the one this image was built from (section 9;
  // review R-08), or the run log would name one commit and the image another. Nothing is read.
  if (options.commit !== options.buildInfo.commit) return stop(state, runDir, "commit-mismatch");

  // 1. The folders under /reader-tmp, and the model checksums before any reading.
  const regenRoot = path.join(paths.readerTmp, "regen");
  const scratchRoot = path.join(paths.readerTmp, "proc");
  await mkdir(regenRoot, { recursive: true, mode: 0o700 });
  await mkdir(scratchRoot, { recursive: true, mode: 0o700 });
  // The temp, home and cache folders the image's TMPDIR, HOME, XDG_CACHE_HOME and
  // npm_config_cache point at (security-design.md section 1): a read-only root has no others.
  for (const folder of WORKING_FOLDERS) {
    await mkdir(path.join(paths.readerTmp, folder), { recursive: true, mode: 0o700 });
  }
  const models = await checkModelFiles(paths.readerLock, paths.readerModules);
  if (!models.ok) return stop(state, runDir, models.reason);
  state.modelChecksums = { ...models.checksums };

  // 2. The snapshot, then the manifest; a bad one stops the run before any bill is read.
  const snapshot = await loadSnapshot(paths.snapshot);
  if (!snapshot.ok) return stop(state, runDir, snapshot.reason);
  state.snapshot = snapshot.snapshot;
  let manifestBytes: Uint8Array;
  try {
    manifestBytes = new Uint8Array(await readFile(path.join(paths.testSet, MANIFEST_FILE)));
  } catch {
    return stop(state, runDir, "bad-manifest", "(file)");
  }
  const manifest = readManifest(manifestBytes);
  if (!manifest.ok) return stop(state, runDir, "bad-manifest", manifest.path);
  state.manifestSha = manifest.sha256;
  const ids = listedBills(manifest.manifest);
  state.billsListed = ids.length;

  // 3. The reader, behind bill-analysis's gateway, and the versions it reports.
  const reader = await options.startReader(scratchRoot);
  if (!reader) return stop(state, runDir, "reader-failed");
  try {
    const made = createBillAnalysisAccuracy(reader.setup);
    if (!made.ok) return await stop(state, runDir, "internal-error");
    const accuracy = made.value;
    const names = reader.readers.map((r) => r.name);
    const versions = reader.readers.map((r) => r.version);
    state.reader = {
      readerName: names.join("_"),
      readerVersion: versions.join("_"),
      promptOrModelVersion: modelVersionOf(state.modelChecksums),
    };
    let approved = reader.readers.length > 0;
    for (const r of reader.readers) {
      const answer = await accuracy.isReaderApprovedForRealBills({
        readerName: r.name,
        readerVersion: r.version,
      });
      approved = approved && answer.ok && answer.value.approved;
    }
    state.serviceApproved = approved;

    // 4. Each bill, in sorted order.
    const admitted: AdmittedBill[] = [];
    for (const testBillId of ids) {
      const dir = billDir(paths.testSet, testBillId);
      const proofStart = performance.now();
      const proof = await proveSynthetic({
        billDir: dir,
        testBillId,
        regenRoot,
        generatorVersion: options.buildInfo.generatorVersion,
        regenerate: options.regenerate,
      });
      state.regenerationMs += elapsed(proofStart);
      if (!proof.ok) {
        state.bills.push({
          testBillId,
          outcome: "refused",
          reason: proof.reason,
          ...safePath(proof.path),
          extraLines: 0,
          macFilesSkipped: 0,
        });
        log("accuracy.bill.refused", { testBillId: logId(testBillId), reasonCode: proof.reason });
        continue;
      }
      const files = await readBillFiles(dir, testBillId, proof.files);
      if (!files.ok) {
        state.bills.push({
          testBillId,
          outcome: "refused",
          reason: files.reason,
          ...safePath(files.path),
          extraLines: 0,
          macFilesSkipped: proof.macFilesSkipped,
        });
        log("accuracy.bill.refused", { testBillId: logId(testBillId), reasonCode: files.reason });
        continue;
      }

      // The checks first: a labelled bill that bill-analysis refuses is `bad-file`, left out of
      // every figure and never read (Q9 A; security-design section 3).
      const checked = await accuracy.checkLabelledBill({
        labelledBill: files.labelled.labelledBill,
        snapshot: snapshot.snapshot,
      });
      if (!checked.ok && checked.error.code === "VALIDATION_FAILED") {
        state.bills.push({
          testBillId,
          outcome: "refused",
          reason: "bad-file",
          path: "labelled-bill.json",
          extraLines: 0,
          macFilesSkipped: proof.macFilesSkipped,
        });
        log("accuracy.bill.refused", { testBillId: logId(testBillId), reasonCode: "bad-file" });
        continue;
      }

      const readStart = performance.now();
      const reading = await readBill(accuracy, files.pages);
      state.readingMs += elapsed(readStart);
      if (reading.ok) state.pagesRead += files.pages.length;

      const bill: AdmittedBill = {
        testBillId,
        coverage: files.coverage,
        labelledLines: labelledLineCount(files.answerKey),
        ...(reading.ok ? { reading: scoreBillLines(files.answerKey, reading.pages) } : {}),
        ...(checked.ok
          ? {
              checks: {
                testBillId,
                issueLabels: files.labelled.issueLabels,
                outcomes: checked.value,
              },
            }
          : {}),
      };
      admitted.push(bill);
      const outcome = runFigures([bill], []).outcomes[0].outcome;
      const reason = outcome === "scored" || outcome === "refused" ? undefined : outcome;
      state.bills.push({
        testBillId,
        outcome,
        ...(reason ? { reason } : {}),
        extraLines: bill.reading?.extra ?? 0,
        macFilesSkipped: proof.macFilesSkipped,
      });
      if (outcome === "scored") log("accuracy.bill.scored", { testBillId: logId(testBillId) });
      else log("accuracy.bill.failed", { testBillId: logId(testBillId), reasonCode: outcome });
    }
    state.replacements = reader.replacements();

    // 5. The figures; nothing scored means no result file.
    const figures = runFigures(
      admitted,
      snapshot.snapshot.checks.map((c) => c.checkId),
    );
    state.notMeasured = [...figures.notMeasured];
    state.features = figures.features;
    if (figures.failure) return await stop(state, runDir, figures.failure);

    // 6. The detailed report, then the result file and its fingerprint, then the run log last.
    await writeDetailReport(runDir, {
      schemaVersion: 1,
      runId: options.runId,
      bills: [...figures.detail],
    });
    const result = {
      schemaVersion: 1,
      runId: options.runId,
      ranAt: state.startedAt.toISOString(),
      readerName: state.reader.readerName,
      readerVersion: state.reader.readerVersion,
      promptOrModelVersion: state.reader.promptOrModelVersion,
      ruleLibraryVersion: snapshot.snapshot.ruleLibraryVersion,
      referenceDataVersions: { ...snapshot.snapshot.referenceDataVersions },
      serviceApproved: state.serviceApproved,
      perBill: figures.perBill,
      lineAccuracyPdf: figures.lineAccuracyPdf,
      lineAccuracyPhoto: figures.lineAccuracyPhoto,
      perCheck: [...figures.perCheck],
      coverage: figures.coverage,
    };
    const written = await writeResultFile(runDir, result, options.renameResult);
    if (!written.ok) return await stop(state, runDir, written.reason, written.path);
    await writeRunLog(runDir, state.log({ fingerprint: written.fingerprint }));
    log("accuracy.run.completed", {
      runId: options.runId,
      sha256: written.fingerprint,
      count: state.bills.filter((b) => b.outcome === "scored").length,
    });
    const someNotScored = state.bills.some(
      (b) =>
        b.outcome === "refused" || b.outcome === "reader-failed" || b.outcome === "checks-failed",
    );
    return someNotScored ? EXIT_SOME_REFUSED : EXIT_OK;
  } finally {
    reader.stop();
    await rm(regenRoot, { recursive: true, force: true });
  }
}
