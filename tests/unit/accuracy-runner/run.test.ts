// The whole accuracy run in process (accuracy-runner plan Step 10), with the recorded-output reader
// from tests/fixtures/synthetic/accuracy-runner/. Every bill, snapshot and reading is made up for
// software tests, and every folder is under the OS temp folder.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AccuracyRunResult } from "@/contracts/server/schemas/shapes";
import { setLogDestination } from "@/contracts/server/log/logger";
import type { RetryPolicy } from "@/contracts/server/retry/policies";
import { canonicalJsonBytes } from "@/scripts/lib/canonical-json";
import { billFiles } from "@/scripts/synthetic-bills/testset/bill";
import { inputsFor, type GeneratorInputs } from "@/scripts/synthetic-bills/testset/inputs";
import { GENERATOR_VERSION } from "@/scripts/synthetic-bills/testset/version";
import { manifestOf } from "@/scripts/synthetic-bills/testset/writer";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import { encodeSnapshotFile } from "@/units/rules-access/library/snapshotFile";
import { RunLog, DetailReport } from "@/units/accuracy-runner/runner/model/runLog";
import {
  EXIT_FAILED,
  EXIT_OK,
  EXIT_SOME_REFUSED,
  modelVersionOf,
  runAccuracy,
  type ReaderHandle,
  type RunOptions,
} from "@/units/accuracy-runner/runner/run";
import * as entry from "@/units/accuracy-runner/runner/main";
import { registerAccuracyLabels } from "@/units/accuracy-runner/shared/logLabels";
import {
  recordedEngine,
  recordingsFor,
  type Recording,
} from "../../fixtures/synthetic/accuracy-runner/recordedReader";

jest.setTimeout(120_000);

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FAST: RetryPolicy = {
  name: "bill-reader",
  attemptTimeoutMs: 2_000,
  retries: 1,
  backoffMs: [1],
  jitterMs: 0,
  timeoutCode: "READ_TIMEOUT",
  retryOn: ["READ_TIMEOUT", "SERVICE_UNAVAILABLE", "INTERNAL"],
};
const CANARY = "CANARY-ACC-5521";

type Files = Map<string, Uint8Array>;
type Generate = (inputs: GeneratorInputs) => Files;

let root: string;
let lines: string[];

beforeAll(() => registerAccuracyLabels());
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "accuracy-run-"));
  lines = [];
  setLogDestination({ write: (line: string) => void lines.push(line) } as never);
});
afterEach(async () => {
  setLogDestination(undefined);
  await rm(root, { recursive: true, force: true });
});

interface Setup {
  readonly bills?: readonly GeneratorInputs[];
  readonly generate?: Generate;
  readonly recordings?: (r: Map<string, Recording>) => void;
  readonly engine?: { name: string; readPage: (i: never) => Promise<unknown> };
}

/** Writes a synthetic set, a snapshot, a reader lock and the build info; returns run options. */
async function prepare(setup: Setup = {}) {
  const bills = setup.bills ?? Array.from({ length: 7 }, (_, i) => inputsFor(31, i));
  const generate = setup.generate ?? billFiles;
  const testSet = path.join(root, "set");
  for (const inputs of bills) {
    for (const [file, bytes] of generate(inputs)) {
      const target = path.join(testSet, "bills", inputs.testBillId, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
  }
  await mkdir(testSet, { recursive: true });
  await writeFile(path.join(testSet, "manifest.json"), canonicalJsonBytes(manifestOf(bills)));
  const snapshot = path.join(root, "snapshot.json");
  await writeFile(snapshot, encodeSnapshotFile(FIXTURE_SNAPSHOT));
  const modules = path.join(root, "reader", "node_modules");
  await mkdir(path.join(modules, "fake-model"), { recursive: true });
  const model = Buffer.from("synthetic model file");
  await writeFile(path.join(modules, "fake-model", "model.bin"), model);
  const lock = path.join(root, "reader", "reader-image.lock.json");
  await writeFile(
    lock,
    JSON.stringify({
      schemaVersion: 1,
      files: [
        {
          package: "fake-model",
          path: "model.bin",
          sha256: createHash("sha256").update(model).digest("hex"),
        },
      ],
    }),
  );
  const recordings = recordingsFor(bills);
  setup.recordings?.(recordings);
  const engine = setup.engine ?? recordedEngine(recordings);
  let stopped = 0;
  const handle: ReaderHandle = {
    setup: {
      engine: engine as never,
      readers: ["recorded-output"],
      tier: "code-tests",
      retryPolicy: FAST,
    },
    readers: [{ name: "recorded-output", version: "1" }],
    replacements: () => 0,
    stop: () => void (stopped += 1),
  };
  const options = (runId = "run-test-1"): RunOptions => ({
    runId,
    commit: COMMIT,
    clean: true,
    paths: {
      testSet,
      snapshot,
      out: path.join(root, "out", "runs", runId),
      readerTmp: path.join(root, "reader-tmp"),
      readerLock: lock,
      readerModules: modules,
    },
    buildInfo: {
      schemaVersion: 1,
      commit: COMMIT,
      checkLogicDigest: "b".repeat(64),
      generatorVersion: GENERATOR_VERSION,
    },
    regenerate: generate,
    startReader: async () => handle,
    now: () => new Date("2026-12-07T10:00:00.000Z"),
  });
  return { bills, options, engine, testSet, lock, modules, stopped: () => stopped };
}

const runDir = (o: RunOptions) => o.paths.out;
const readJson = async (file: string) => JSON.parse(await readFile(file, "utf8"));
const resultOf = (o: RunOptions) => readJson(path.join(runDir(o), "accuracy-result.json"));
const runLogOf = async (o: RunOptions) =>
  RunLog.parse(await readJson(path.join(runDir(o), "run-log.json")));
const hasResult = async (o: RunOptions) =>
  (await readdir(runDir(o))).includes("accuracy-result.json");

describe("a synthetic run", () => {
  it("runs a small set through and writes a result file the shared schema accepts", async () => {
    const { options, bills, stopped } = await prepare();
    const o = options();
    expect(await runAccuracy(o)).toBe(EXIT_OK);
    const raw = await readFile(path.join(runDir(o), "accuracy-result.json"));
    const result = AccuracyRunResult.parse(JSON.parse(raw.toString("utf8")));
    expect(result.perBill).toHaveLength(bills.length);
    expect(result.perCheck.map((c) => c.checkId)).toEqual(
      FIXTURE_SNAPSHOT.checks.map((c) => c.checkId).sort(),
    );
    const log = await runLogOf(o);
    expect(log.complete).toBe(true);
    expect(log.fingerprint).toBe(createHash("sha256").update(raw).digest("hex"));
    expect(log.counts).toMatchObject({ listed: 7, admitted: 7, scored: 7, refused: 0, failed: 0 });
    const detail = DetailReport.parse(
      await readJson(path.join(runDir(o), "local-only", "detail-report.json")),
    );
    expect(detail.bills).toHaveLength(7);
    expect(stopped()).toBe(1);
    expect((await readdir(path.join(o.paths.readerTmp))).sort()).toEqual([
      "cache",
      "home",
      "proc",
      "tmp",
    ]);
    expect(await readdir(path.join(o.paths.readerTmp, "cache"))).toEqual(["npm"]);
  });

  it("scores the planted issues: each planted check is found where it was planted", async () => {
    const { options } = await prepare();
    const o = options();
    await runAccuracy(o);
    const result = AccuracyRunResult.parse(await resultOf(o));
    for (const id of [
      "chk_cal-01",
      "chk_cal-03",
      "chk_cal-07",
      "chk_dup-01",
      "chk_los-01",
      "chk_los-03",
    ]) {
      expect(result.perCheck.find((c) => c.checkId === id)).toMatchObject({
        billsWithError: 1,
        billsWithout: 6,
        precision: 1,
        missedIssueRate: 0,
      });
    }
  });

  it("gives byte-identical files on two runs apart from runId and ranAt", async () => {
    const { options } = await prepare();
    const a = options("run-a");
    const b = options("run-b");
    await runAccuracy(a);
    await runAccuracy(b);
    const strip = (r: Record<string, unknown>) => ({ ...r, runId: "", ranAt: "" });
    expect(strip(await resultOf(a))).toEqual(strip(await resultOf(b)));
    const detailA = await readJson(path.join(runDir(a), "local-only", "detail-report.json"));
    const detailB = await readJson(path.join(runDir(b), "local-only", "detail-report.json"));
    expect({ ...detailA, runId: "" }).toEqual({ ...detailB, runId: "" });
  });

  it("takes the versions from the reader and the snapshot, with serviceApproved false", async () => {
    const { options } = await prepare();
    const o = options();
    await runAccuracy(o);
    const result = AccuracyRunResult.parse(await resultOf(o));
    const log = await runLogOf(o);
    expect(result).toMatchObject({
      readerName: "recorded-output",
      readerVersion: "1",
      promptOrModelVersion: modelVersionOf(log.reader.modelChecksums),
      ruleLibraryVersion: FIXTURE_SNAPSHOT.ruleLibraryVersion,
      referenceDataVersions: FIXTURE_SNAPSHOT.referenceDataVersions,
      serviceApproved: false,
    });
    expect(log).toMatchObject({
      reader: { readerName: "recorded-output", readerVersion: "1" },
      serviceApproved: false,
      rules: { ruleLibraryVersion: FIXTURE_SNAPSHOT.ruleLibraryVersion },
      checkLogicDigest: "b".repeat(64),
      generatorVersion: GENERATOR_VERSION,
      imageId: `accuracy-runner:${COMMIT}`,
    });
    expect(Object.keys(log.reader.modelChecksums)).toEqual(["fake-model/model.bin"]);
  });

  it("keeps a poor photo out of the photo figure and counts its misread lines", async () => {
    const bills = [inputsFor(31, 0), inputsFor(31, 7), inputsFor(31, 14)]; // pdf, good, poor
    const { options } = await prepare({ bills });
    const o = options();
    await runAccuracy(o);
    const result = AccuracyRunResult.parse(await resultOf(o));
    expect(result.lineAccuracyPdf).toBe(1);
    expect(result.lineAccuracyPhoto).toBe(1);
    const poor = result.perBill.find((b) => b.testBillId === bills[2].testBillId)!;
    expect(poor.lineAccuracy).toBeLessThan(1);
    const log = await runLogOf(o);
    expect(log.bills.find((b) => b.testBillId === bills[2].testBillId)!.extraLines).toBeGreaterThan(
      0,
    );
  });
});

describe("failures inside a run", () => {
  it("a reader failure gives reader-failed and the bill still counts in perCheck", async () => {
    const bills = Array.from({ length: 7 }, (_, i) => inputsFor(31, i));
    const target = bills[0]; // planted chk_cal-01
    const { options } = await prepare({
      bills,
      recordings: (r) => {
        const first = createHash("sha256")
          .update(billFiles(target).get("pages/page-01.pdf")!)
          .digest("hex");
        r.set(first, { fail: "SERVICE_UNAVAILABLE" });
      },
    });
    const o = options();
    expect(await runAccuracy(o)).toBe(EXIT_SOME_REFUSED);
    const result = AccuracyRunResult.parse(await resultOf(o));
    expect(result.perBill.map((b) => b.testBillId)).not.toContain(target.testBillId);
    expect(result.perCheck.find((c) => c.checkId === "chk_cal-01")).toMatchObject({
      billsWithError: 1,
      precision: 1,
    });
    const log = await runLogOf(o);
    expect(log.bills.find((b) => b.testBillId === target.testBillId)).toMatchObject({
      outcome: "reader-failed",
      reason: "reader-failed",
    });
    expect(log.counts.failed).toBe(1);
  });

  it("a labelled bill that bill-analysis refuses is bad-file and feeds no figure (Q9 A)", async () => {
    const bills = Array.from({ length: 3 }, (_, i) => inputsFor(31, i));
    const broken = bills[1].testBillId;
    const generate: Generate = (inputs) => {
      const files = billFiles(inputs);
      if (inputs.testBillId !== broken) return files;
      const labelled = JSON.parse(Buffer.from(files.get("labelled-bill.json")!).toString("utf8"));
      labelled.labelledBill.notAField = CANARY;
      files.set("labelled-bill.json", canonicalJsonBytes(labelled));
      return files;
    };
    const { options, engine } = await prepare({ bills, generate });
    const o = options();
    expect(await runAccuracy(o)).toBe(EXIT_SOME_REFUSED);
    const result = AccuracyRunResult.parse(await resultOf(o));
    expect(result.perBill.map((b) => b.testBillId)).not.toContain(broken);
    expect(result.perBill).toHaveLength(2);
    const coverageTotal = Object.values(result.coverage.byFormat).reduce((a, b) => a + b, 0);
    expect(coverageTotal).toBe(2);
    for (const check of result.perCheck) {
      expect(check.billsWithError + check.billsWithout).toBe(2);
    }
    const log = await runLogOf(o);
    expect(log.bills.find((b) => b.testBillId === broken)).toMatchObject({
      outcome: "refused",
      reason: "bad-file",
      path: "labelled-bill.json",
    });
    expect(log.counts).toMatchObject({ refused: 1, failed: 0, scored: 2 });
    expect(log.reasons["bad-file"]).toBe(1);
    // The refused bill is never read: only the other two bills' pages reach the reader.
    const pagesOf = (b: GeneratorInputs) =>
      [...billFiles(b).keys()].filter((f) => f.startsWith("pages/")).length;
    expect((engine as unknown as { calls: string[] }).calls).toHaveLength(
      pagesOf(bills[0]) + pagesOf(bills[2]),
    );
    const detail = DetailReport.parse(
      await readJson(path.join(runDir(o), "local-only", "detail-report.json")),
    );
    expect(detail.bills.map((b) => b.testBillId)).not.toContain(broken);
    expect(lines.join("\n")).not.toContain(CANARY);
  });

  it("refused bills give exit code 2 and feed no figure", async () => {
    const { options, bills, testSet } = await prepare();
    const target = bills[3];
    const file = path.join(testSet, "bills", target.testBillId, "coverage.json");
    const bytes = Buffer.from(await readFile(file));
    bytes[5] ^= 1;
    await writeFile(file, bytes);
    const o = options();
    expect(await runAccuracy(o)).toBe(EXIT_SOME_REFUSED);
    const result = AccuracyRunResult.parse(await resultOf(o));
    expect(result.perBill.map((b) => b.testBillId)).not.toContain(target.testBillId);
    expect(Object.values(result.coverage.byFormat).reduce((a, b) => a + b, 0)).toBe(6);
    const log = await runLogOf(o);
    expect(log.bills.find((b) => b.testBillId === target.testBillId)).toMatchObject({
      outcome: "refused",
      reason: "not-synthetic",
      path: "coverage.json",
    });
    expect(log.reasons).toEqual({ "not-synthetic": 1 });
  });

  it("nothing scored gives exit code 1 and no result file", async () => {
    const bills = [inputsFor(31, 0)];
    const { options, testSet } = await prepare({ bills });
    await writeFile(path.join(testSet, "bills", bills[0].testBillId, "extra.txt"), "made up");
    const o = options();
    expect(await runAccuracy(o)).toBe(EXIT_FAILED);
    expect(await hasResult(o)).toBe(false);
    expect(await runLogOf(o)).toMatchObject({ complete: false, failure: "nothing-scored" });
  });

  it("a bad snapshot gives no result file and reads no bill", async () => {
    const { options, engine } = await prepare();
    const o = options();
    await writeFile(o.paths.snapshot, "{}");
    expect(await runAccuracy(o)).toBe(EXIT_FAILED);
    expect(await hasResult(o)).toBe(false);
    expect(await runLogOf(o)).toMatchObject({ complete: false, failure: "bad-snapshot" });
    expect((engine as ReturnType<typeof recordedEngine>).calls).toEqual([]);
  });

  it("a bad manifest gives no result file and reads no bill", async () => {
    const { options, engine, testSet } = await prepare();
    await writeFile(
      path.join(testSet, "manifest.json"),
      JSON.stringify({ schemaVersion: 1, notice: "x", testBillIds: [], extra: CANARY }),
    );
    const o = options();
    expect(await runAccuracy(o)).toBe(EXIT_FAILED);
    expect(await hasResult(o)).toBe(false);
    expect(await runLogOf(o)).toMatchObject({ complete: false, failure: "bad-manifest" });
    expect((engine as ReturnType<typeof recordedEngine>).calls).toEqual([]);
  });

  it("a changed model checksum stops the run before reading", async () => {
    const { options, engine, modules } = await prepare();
    await writeFile(path.join(modules, "fake-model", "model.bin"), "changed");
    const o = options();
    expect(await runAccuracy(o)).toBe(EXIT_FAILED);
    expect(await runLogOf(o)).toMatchObject({
      complete: false,
      failure: "model-checksum-mismatch",
    });
    expect((engine as ReturnType<typeof recordedEngine>).calls).toEqual([]);
  });

  it("a --commit that differs from build-info.json stops the run before reading (R-08)", async () => {
    const { options, engine } = await prepare();
    const base = options();
    const o: RunOptions = {
      ...base,
      commit: base.buildInfo.commit.replace(/^./, (c) => (c === "a" ? "b" : "a")),
    };
    let started = false;
    const watched: RunOptions = {
      ...o,
      startReader: async (root) => {
        started = true;
        return base.startReader(root);
      },
    };
    expect(await runAccuracy(watched)).toBe(EXIT_FAILED);
    expect(await hasResult(o)).toBe(false);
    expect(await runLogOf(o)).toMatchObject({
      complete: false,
      failure: "commit-mismatch",
      commit: o.commit,
      imageId: `accuracy-runner:${base.buildInfo.commit}`,
    });
    expect(started).toBe(false);
    expect((engine as ReturnType<typeof recordedEngine>).calls).toEqual([]);
  });

  it("a reader that cannot start stops the run", async () => {
    const { options } = await prepare();
    const o = { ...options(), startReader: async () => undefined };
    expect(await runAccuracy(o)).toBe(EXIT_FAILED);
    expect(await runLogOf(o)).toMatchObject({ complete: false, failure: "reader-failed" });
  });

  it("an interrupted run leaves no complete result file", async () => {
    const { options } = await prepare();
    const o: RunOptions = {
      ...options(),
      renameResult: async () => {
        throw new Error(`interrupted ${CANARY}`);
      },
    };
    expect(await runAccuracy(o)).toBe(EXIT_FAILED);
    expect(await hasResult(o)).toBe(false);
    expect(await runLogOf(o)).toMatchObject({ complete: false, failure: "internal-error" });
  });
});

describe("canaries never reach the screen, the run log or the result file (NFR8.1)", () => {
  const withCanary = (inputs: GeneratorInputs): GeneratorInputs => ({
    ...inputs,
    pages: inputs.pages.map((p) => ({
      lines: p.lines.map((l, i) => (i === 0 ? { ...l, description: `${CANARY} item` } : l)),
    })),
  });

  async function outputs(o: RunOptions): Promise<string> {
    const dir = runDir(o);
    const parts = [lines.join("\n")];
    for (const name of ["run-log.json", "accuracy-result.json"]) {
      try {
        parts.push(await readFile(path.join(dir, name), "utf8"));
      } catch {
        // not written on this path
      }
    }
    return parts.join("\n");
  }

  it("on a scored run with canary line text", async () => {
    const bills = [withCanary(inputsFor(31, 0)), withCanary(inputsFor(31, 7))];
    const { options } = await prepare({ bills });
    const o = options();
    expect(await runAccuracy(o)).toBe(EXIT_OK);
    const detail = await readFile(path.join(runDir(o), "local-only", "detail-report.json"), "utf8");
    expect(detail).toBeDefined();
    expect(await outputs(o)).not.toContain(CANARY);
  });

  it("on a reader message", async () => {
    const bills = [withCanary(inputsFor(31, 0))];
    const engine = {
      name: "recorded-output",
      readPage: async () => ({ ok: false, error: { code: "INTERNAL", message: CANARY } }),
    };
    const { options } = await prepare({ bills, engine });
    const o = options();
    await runAccuracy(o);
    expect(await outputs(o)).not.toContain(CANARY);
  });

  it("on a schema error", async () => {
    const bills = [inputsFor(31, 0), inputsFor(31, 1)];
    const generate: Generate = (inputs) => {
      const files = billFiles(inputs);
      if (inputs.testBillId === bills[0].testBillId) {
        const coverage = JSON.parse(Buffer.from(files.get("coverage.json")!).toString("utf8"));
        files.set("coverage.json", canonicalJsonBytes({ ...coverage, state: CANARY }));
      }
      return files;
    };
    const { options } = await prepare({ bills, generate });
    const o = options();
    expect(await runAccuracy(o)).toBe(EXIT_SOME_REFUSED);
    expect(
      (await runLogOf(o)).bills.find((b) => b.testBillId === bills[0].testBillId),
    ).toMatchObject({
      reason: "bad-file",
      path: "coverage.state",
    });
    expect(await outputs(o)).not.toContain(CANARY);
  });

  it("on a check failure", async () => {
    const bills = [withCanary(inputsFor(31, 0))];
    const generate: Generate = (inputs) => {
      const files = billFiles(inputs);
      const labelled = JSON.parse(Buffer.from(files.get("labelled-bill.json")!).toString("utf8"));
      labelled.labelledBill.case = CANARY;
      files.set("labelled-bill.json", canonicalJsonBytes(labelled));
      return files;
    };
    const { options } = await prepare({ bills, generate });
    const o = options();
    await runAccuracy(o);
    expect(await outputs(o)).not.toContain(CANARY);
  });

  it("on an uncaught exception", async () => {
    const bills = [withCanary(inputsFor(31, 0))];
    const engine = {
      name: "recorded-output",
      readPage: async () => {
        throw new Error(CANARY);
      },
    };
    const { options } = await prepare({ bills, engine });
    const o: RunOptions = {
      ...options(),
      regenerate: () => {
        throw new Error(CANARY);
      },
    };
    expect(await runAccuracy(o)).toBe(EXIT_FAILED);
    expect(await runLogOf(o)).toMatchObject({ failure: "internal-error" });
    expect(await outputs(o)).not.toContain(CANARY);
  });
});

describe("the container entry point", () => {
  it("takes only the run ID, the commit, the clean flag and the reader count", () => {
    expect(
      entry.parseRunArgs(["--run-id", "run-1", "--commit", COMMIT, "--clean", "true"]),
    ).toEqual({
      runId: "run-1",
      commit: COMMIT,
      clean: "true",
    });
    expect(
      entry.parseRunArgs([
        "--run-id",
        "run-1",
        "--commit",
        COMMIT,
        "--clean",
        "false",
        "--readers",
        "6",
      ]),
    ).toMatchObject({ readers: 6 });
    expect(entry.parseRunArgs(["--run-id", "run-1", "--commit", COMMIT])).toBeUndefined();
    expect(
      entry.parseRunArgs(["--run-id", "run 1", "--commit", COMMIT, "--clean", "true"]),
    ).toBeUndefined();
    expect(
      entry.parseRunArgs([
        "--run-id",
        "run-1",
        "--commit",
        COMMIT,
        "--clean",
        "true",
        "--token",
        "x",
      ]),
    ).toBeUndefined();
    expect(
      entry.parseRunArgs(["--run-id", "a", "--run-id", "b", "--commit", COMMIT, "--clean", "true"]),
    ).toBeUndefined();
    expect(
      entry.parseRunArgs([
        "--run-id",
        "run-1",
        "--commit",
        COMMIT,
        "--clean",
        "true",
        "--readers",
        "99",
      ]),
    ).toBeUndefined();
  });

  it("fixes the container's places and the in-container reader", () => {
    expect(entry.CONTAINER_PATHS).toEqual({
      testSet: "/test-set",
      snapshot: "/snapshot.json",
      out: "/out",
      readerTmp: "/reader-tmp",
      readerLock: "/reader/reader-image.lock.json",
      readerModules: "/reader/node_modules",
    });
    expect([entry.READER_COMMAND, ...entry.READER_ARGS]).toEqual([
      "/nodejs/bin/node",
      "/reader/src/main.ts",
    ]);
  });

  it("refuses bad arguments and missing build information with exit code 1, logging codes only", async () => {
    expect(await entry.main(["--run-id", CANARY])).toBe(EXIT_FAILED);
    expect(
      await entry.main(
        ["--run-id", "run-1", "--commit", COMMIT, "--clean", "true"],
        path.join(root, "none.json"),
      ),
    ).toBe(EXIT_FAILED);
    expect(lines.join("\n")).toContain('"reasonCode":"internal-error"');
    expect(lines.join("\n")).not.toContain(CANARY);
  });

  it("starts no reader from a missing or malformed lock file, or when no process can start", async () => {
    expect(await entry.containerReader(1, path.join(root, "none.json"))(root)).toBeUndefined();
    await writeFile(path.join(root, "lock.json"), JSON.stringify({ readers: [] }));
    expect(await entry.containerReader(1, path.join(root, "lock.json"))(root)).toBeUndefined();
    await writeFile(
      path.join(root, "lock.json"),
      JSON.stringify({ readers: [{ name: "pdfjs-text", version: "6.5.438" }] }),
    );
    // /nodejs/bin/node does not exist outside the image, so no process can start.
    expect(
      await entry.containerReader(1, path.join(root, "lock.json"))(path.join(root, "proc")),
    ).toBeUndefined();
  });
});
