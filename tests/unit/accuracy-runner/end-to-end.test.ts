// End to end in process (accuracy-runner plan Step 12): make-set writes 6 made-up bills, the runner
// reads them with the recorded-output reader, and the version-first import reader accepts the result
// file. Every bill, snapshot and reading is synthetic, and every folder is under the OS temp folder.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setLogDestination } from "@/contracts/server/log/logger";
import type { RetryPolicy } from "@/contracts/server/retry/policies";
import { readVersioned } from "@/contracts/server/versioning/readVersioned";
import { makeSet } from "@/scripts/accuracy/make-set";
import { billFiles } from "@/scripts/synthetic-bills/testset/bill";
import { setInputs } from "@/scripts/synthetic-bills/testset/writer";
import { GENERATOR_VERSION } from "@/scripts/synthetic-bills/testset/version";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import { encodeSnapshotFile } from "@/units/rules-access/library/snapshotFile";
import { RunLog } from "@/units/accuracy-runner/runner/model/runLog";
import { EXIT_OK, runAccuracy, type ReaderHandle } from "@/units/accuracy-runner/runner/run";
import { registerAccuracyLabels } from "@/units/accuracy-runner/shared/logLabels";
import {
  recordedEngine,
  recordingsFor,
} from "../../fixtures/synthetic/accuracy-runner/recordedReader";

jest.setTimeout(120_000);

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const SEED = 20261207;
const FAST: RetryPolicy = {
  name: "bill-reader",
  attemptTimeoutMs: 2_000,
  retries: 1,
  backoffMs: [1],
  jitterMs: 0,
  timeoutCode: "READ_TIMEOUT",
  retryOn: ["READ_TIMEOUT", "SERVICE_UNAVAILABLE", "INTERNAL"],
};

let root: string;
beforeAll(() => registerAccuracyLabels());
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "accuracy-e2e-"));
  setLogDestination({ write: () => undefined } as never);
});
afterEach(async () => {
  setLogDestination(undefined);
  await rm(root, { recursive: true, force: true });
});

it("make-set, then the runner, then the import reader accepting the result", async () => {
  const repo = path.join(root, "repo");
  await mkdir(repo);
  const testSet = path.join(root, "set");
  const made = await makeSet(["--out", testSet, "--count", "6", "--seed", String(SEED)], repo);
  if (!made.ok) throw new Error(made.reason);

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
  const bills = setInputs(6, SEED);
  expect(bills.map((b) => b.testBillId).sort()).toEqual([...made.testBillIds].sort());
  const handle: ReaderHandle = {
    setup: {
      engine: recordedEngine(recordingsFor(bills)) as never,
      readers: ["recorded-output"],
      tier: "code-tests",
      retryPolicy: FAST,
    },
    readers: [{ name: "recorded-output", version: "1" }],
    replacements: () => 0,
    stop: () => undefined,
  };
  const out = path.join(root, "out", "runs", "run-e2e");
  const code = await runAccuracy({
    runId: "run-e2e",
    commit: COMMIT,
    clean: true,
    paths: {
      testSet,
      snapshot,
      out,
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
    regenerate: billFiles,
    startReader: async () => handle,
  });
  expect(code).toBe(EXIT_OK);

  const bytes = await readFile(path.join(out, "accuracy-result.json"));
  const imported = readVersioned("accuracy-run-result", JSON.parse(bytes.toString("utf8")));
  if (!imported.ok) throw new Error(imported.error.code);
  expect(imported.value.perBill.map((b) => b.testBillId).sort()).toEqual(
    [...made.testBillIds].sort(),
  );
  const runLog = RunLog.parse(JSON.parse(await readFile(path.join(out, "run-log.json"), "utf8")));
  expect(runLog).toMatchObject({ complete: true, counts: { listed: 6, scored: 6 } });
  expect(runLog.fingerprint).toBe(createHash("sha256").update(bytes).digest("hex"));
});
