/**
 * The test set's synthetic fixture writer (test-set-quality code-generation Step 17). Writes, from
 * made-up values only, into `tests/fixtures/synthetic/test-set-quality/`:
 *
 *   pages/page-01.png, pages/page-01.pdf   small redacted pages carrying the synthetic notice
 *   pages/two-page.pdf                     refused as a redacted page (one page each)
 *   pages/encrypted.pdf                    refused by the renderer
 *   crafted/*.pdf                          JavaScript, launch action, embedded file, XFA, embedded font
 *   envelopes/label-<n>.json               labels in envelope form (FD review-02 R-12)
 *   c5/*.json                              C5 accuracy-run result files for Group 3
 *   manifest.json                          every file with its SHA-256, and the notice
 *
 * Large files (25,000,000 bytes, 2 GiB) are made at test time by `fixtures.ts` and never written
 * here. Deterministic: two runs give byte-identical files, and `--check` compares the committed
 * files with a fresh run without writing. No real or redacted bill is ever used (team.md Testing
 * Posture).
 *
 * Usage: `npx tsx --conditions=react-server --import ./scripts/lib/server-only-hook.mjs
 * scripts/test-set-quality/make-fixtures.ts [--check]`.
 *
 * `--seed <n>` (code-generation Step 57) instead writes the timing tests' seed of `n` synthetic
 * bill registrations (at most 2,000, the `registerSyntheticSet` limit) to `PERF_SEED_FILE`, under
 * the git-ignored `perf-results/`. The timing tests register it into their own database. It is
 * deterministic, made-up and never committed.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { AccuracyRunResult } from "../../contracts/server/schemas/shapes";
import type { TestBillId } from "../../contracts/types/ids";
import { envelopeFor, syntheticInputs } from "./envelopes";
import {
  SYNTHETIC_NOTICE,
  embeddedFilePdf,
  embeddedFontPdf,
  encryptedPdf,
  javascriptPdf,
  launchActionPdf,
  multiPagePdf,
  onePagePdf,
  syntheticPng,
  xfaPdf,
} from "./fixtures";

/** Where the writer writes, relative to the repository root. */
export const FIXTURE_DIR = "tests/fixtures/synthetic/test-set-quality";

/** How many label envelopes are written (synthetic bills 0, 1 and 2 of seed 24). */
const ENVELOPES = 3;

const json = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);

/** A synthetic C5 result over the first `ENVELOPES` synthetic bills (IDs and scores only). */
function c5Result(): Record<string, unknown> {
  const ids = Array.from({ length: ENVELOPES }, (_, i) => syntheticInputs(i).testBillId);
  const result = {
    schemaVersion: 1,
    runId: "run-synthetic-0001",
    ranAt: "2026-12-01T10:00:00.000Z",
    readerName: "synthetic-reader",
    readerVersion: "0.0.1",
    promptOrModelVersion: "synthetic-prompt-1",
    ruleLibraryVersion: "rules-synthetic-1",
    referenceDataVersions: { "drug-prices": "synthetic-1" },
    serviceApproved: false,
    perBill: ids.map((testBillId, i) => ({
      testBillId,
      lineAccuracy: i === 0 ? 1 : 0.95,
      format: i === 2 ? "photo" : "pdf",
    })),
    lineAccuracyPdf: 0.975,
    lineAccuracyPhoto: 0.95,
    perCheck: [
      {
        checkId: "chk_doc-08",
        billsWithError: 1,
        billsWithout: 2,
        precision: 1,
        missedIssueRate: 0,
      },
    ],
    coverage: {
      byState: { KA: ENVELOPES },
      byHospitalType: { private: ENVELOPES },
      byProcedure: { general: ENVELOPES },
      byFormat: { pdf: 2, photo: 1 },
      byCaptureQuality: { good: ENVELOPES },
    },
  };
  // The fixture is only useful if the contracts schema accepts it.
  AccuracyRunResult.parse(result);
  return result;
}

/** Every fixture file, by its path under {@link FIXTURE_DIR}. */
export function fixtureFiles(): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  files.set("pages/page-01.png", syntheticPng(64, 32));
  files.set("pages/page-01.pdf", onePagePdf());
  files.set("pages/two-page.pdf", multiPagePdf(2));
  files.set("pages/encrypted.pdf", encryptedPdf());
  files.set("crafted/javascript.pdf", javascriptPdf());
  files.set("crafted/launch-action.pdf", launchActionPdf());
  files.set("crafted/embedded-file.pdf", embeddedFilePdf());
  files.set("crafted/xfa.pdf", xfaPdf());
  files.set("crafted/embedded-font.pdf", embeddedFontPdf());
  for (let i = 0; i < ENVELOPES; i += 1) {
    const id = syntheticInputs(i).testBillId as TestBillId;
    files.set(`envelopes/label-${i}.json`, json(envelopeFor(id, i)));
  }
  const result = c5Result();
  files.set("c5/run-synthetic.json", json(result));
  files.set("c5/run-unknown-version.json", json({ ...result, schemaVersion: 99 }));
  files.set("c5/run-unlisted-field.json", json({ ...result, readerOutput: "not allowed" }));
  const manifest = {
    schemaVersion: 1,
    notice: SYNTHETIC_NOTICE,
    files: [...files.entries()]
      .map(([file, bytes]) => ({ file, sha256: createHash("sha256").update(bytes).digest("hex") }))
      .sort((a, b) => a.file.localeCompare(b.file)),
  };
  files.set("manifest.json", json(manifest));
  return files;
}

/** Where `--seed` writes the timing tests' seed, relative to the repository root (git-ignored). */
export const PERF_SEED_FILE = "perf-results/test-set-quality-seed.json";

const SEED_STATES = ["kerala", "karnataka", "tamil-nadu", "maharashtra", "delhi"];
const SEED_HOSPITALS = ["private", "trust", "government"];
const SEED_PROCEDURES = ["appendectomy", "cataract", "knee-replacement", "angioplasty"];

/**
 * The timing tests' seed (Step 57): `count` synthetic bill registrations with made-up IDs,
 * coverage spread over a few states, hospital types and procedures, and made-up answer-key
 * fingerprints. Deterministic: the same count gives the same seed.
 */
export function perfSeed(count: number) {
  if (!Number.isInteger(count) || count < 1 || count > 2000)
    throw new Error("the seed holds 1 to 2,000 bills");
  const hash = (text: string) => createHash("sha256").update(text).digest();
  const bills = Array.from({ length: count }, (_, i) => {
    const pdf = i % 3 !== 0;
    return {
      testBillId: `tbl_${hash(`perf-seed-bill-${i}`).toString("base64url").slice(0, 22)}`,
      coverage: {
        documentFormat: pdf ? "pdf" : "photo",
        captureQuality: pdf ? "digital" : "good",
        indianState: SEED_STATES[i % SEED_STATES.length],
        hospitalType: SEED_HOSPITALS[i % SEED_HOSPITALS.length],
        procedureType: SEED_PROCEDURES[i % SEED_PROCEDURES.length],
        billType: "final",
        hasDischargeSummary: i % 2 === 0,
      },
      answerKey: {
        fingerprint: hash(`perf-seed-answer-key-${i}`).toString("hex"),
        generatorVersion: "accuracy-gen-1",
      },
    };
  });
  return { schemaVersion: 1 as const, notice: SYNTHETIC_NOTICE, bills };
}

async function writeSeed(count: number): Promise<void> {
  const target = path.resolve(PERF_SEED_FILE);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, json(perfSeed(count)));
  console.log(`wrote ${count} synthetic seed bills to ${PERF_SEED_FILE}`);
}

async function main(): Promise<void> {
  const seedAt = process.argv.indexOf("--seed");
  if (seedAt >= 0) return writeSeed(Number(process.argv[seedAt + 1]));
  const check = process.argv.includes("--check");
  const root = path.resolve(FIXTURE_DIR);
  const stale: string[] = [];
  for (const [relative, bytes] of fixtureFiles()) {
    const target = path.join(root, relative);
    if (check) {
      const current = await readFile(target).catch(() => undefined);
      if (!current || !Buffer.from(bytes).equals(current)) stale.push(relative);
      continue;
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  if (stale.length > 0) {
    console.error(`stale test-set fixtures: ${stale.join(", ")}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    check ? "test-set fixtures are current" : `wrote the test-set fixtures to ${FIXTURE_DIR}`,
  );
}

const isMain = process.argv[1] && /make-fixtures\.ts$/.test(process.argv[1]);
if (isMain) {
  main().catch((error: unknown) => {
    console.error("test-set fixtures: failed", error);
    process.exitCode = 1;
  });
}
