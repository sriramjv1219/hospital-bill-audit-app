// The synthetic test-set generator (accuracy-runner plan Step 8, "Generator"). Every bill is made up
// for software tests; the test set is written under the OS temp folder, never in the repository.
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import { runChecksOnLabelled } from "@/units/bill-analysis/checks/runner";
import { LabelledBill } from "@/units/bill-analysis/model/checks";
import { FIXTURE_DIR, generateAll } from "@/scripts/synthetic-bills/generate";
import { billFiles, formatInr, labelledBillOf } from "@/scripts/synthetic-bills/testset/bill";
import { PLANTED_CHECKS, inputsFor, stayDays } from "@/scripts/synthetic-bills/testset/inputs";
import { GENERATOR_VERSION } from "@/scripts/synthetic-bills/testset/version";
import { setInputs, writeTestSet } from "@/scripts/synthetic-bills/testset/writer";
import { GeneratorInputs, LabelledBillFile } from "@/units/accuracy-runner/runner/model/billFiles";
import { readBillFiles } from "@/units/accuracy-runner/runner/testset/billFiles";
import { listBillFolder } from "@/units/accuracy-runner/runner/testset/listing";
import { readManifest } from "@/units/accuracy-runner/shared/manifest";

jest.setTimeout(120_000);

const SEED = 42;
const REPO_ROOT = path.resolve(__dirname, "../../..");

/** Bill indexes covering each format and capture quality (bills cycle 7 slots, then 3 formats). */
const PDF = 0;
const GOOD_PHOTO = 7;
const POOR_PHOTO = 14;

describe("generator: determinism", () => {
  it.each([
    ["digital PDF", PDF],
    ["good photo", GOOD_PHOTO],
    ["poor photo", POOR_PHOTO],
  ])("gives identical bytes twice for a %s bill", (_name, index) => {
    const inputs = inputsFor(SEED, index);
    const first = billFiles(inputs);
    const second = billFiles(inputsFor(SEED, index));
    expect([...first.keys()]).toEqual([...second.keys()]);
    for (const [file, bytes] of first) {
      expect(Buffer.compare(Buffer.from(bytes), Buffer.from(second.get(file)!))).toBe(0);
    }
  });

  it("makes each format and quality in the sample", () => {
    expect([PDF, GOOD_PHOTO, POOR_PHOTO].map((i) => inputsFor(SEED, i).captureQuality)).toEqual([
      "digital",
      "good",
      "poor",
    ]);
  });

  it("pins the SHA-256 of a fixed sample for the current GENERATOR_VERSION", () => {
    // Raise GENERATOR_VERSION and update this hash whenever the generator's output changes.
    const hash = createHash("sha256");
    for (const i of [0, 1, 2, 3, 4, 5, 6, 7, 14]) {
      for (const [file, bytes] of billFiles(inputsFor(SEED, i))) {
        hash.update(file);
        hash.update("\0");
        hash.update(bytes);
      }
    }
    expect({ version: GENERATOR_VERSION, sha256: hash.digest("hex") }).toEqual({
      version: "accuracy-gen-1",
      sha256: "c74f8272357a0f67d3e027f5e8331d7cea2c485500edca72bbb537f9078b3a6e",
    });
  });

  it("leaves the existing bill-analysis fixtures byte-identical", async () => {
    for (const [file, bytes] of generateAll()) {
      if (!file.startsWith(FIXTURE_DIR)) continue;
      const committed = await readFile(path.join(REPO_ROOT, file));
      expect({ file, same: Buffer.compare(committed, Buffer.from(bytes)) === 0 }).toEqual({
        file,
        same: true,
      });
    }
  });
});

describe("generator: the planted issues", () => {
  it("a 500-bill set from one seed has at least 10 bills with and 30 without each planted issue", () => {
    const inputs = setInputs(500, SEED);
    for (const check of PLANTED_CHECKS) {
      const withIssue = inputs.filter((b) => b.plantedIssues.some((p) => p.checkId === check));
      expect({ check, with: withIssue.length >= 10 }).toEqual({ check, with: true });
      expect({ check, without: inputs.length - withIssue.length >= 30 }).toEqual({
        check,
        without: true,
      });
    }
  });

  it("plants every issue with every format and quality", () => {
    const inputs = setInputs(105, SEED);
    for (const check of PLANTED_CHECKS) {
      const qualities = new Set(
        inputs
          .filter((b) => b.plantedIssues.some((p) => p.checkId === check))
          .map((b) => b.captureQuality),
      );
      expect({ check, qualities: [...qualities].sort() }).toEqual({
        check,
        qualities: ["digital", "good", "poor"],
      });
    }
  });

  it("makes LabelledBills the checks accept, where each planted issue is found and no other", () => {
    for (let i = 0; i < 21; i += 1) {
      const inputs = inputsFor(SEED, i);
      const file = labelledBillOf(inputs);
      expect(LabelledBill.safeParse(file.labelledBill).success).toBe(true);
      const run = runChecksOnLabelled({
        labelledBill: file.labelledBill,
        snapshot: FIXTURE_SNAPSHOT,
      });
      if (!run.ok) throw new Error(`checks failed on bill ${i}`);
      const found: string[] = run.value
        .filter((o) => o.outcome === "finding")
        .map((o) => o.checkId);
      const planted = inputs.plantedIssues.map((p) => p.checkId);
      for (const check of PLANTED_CHECKS) {
        expect({ i, check, found: found.includes(check) }).toEqual({
          i,
          check,
          found: planted.includes(check),
        });
      }
    }
  });

  it("labels line issues on their lines and whole-bill issues on no line", () => {
    const byCheck = new Map(
      setInputs(7, SEED).flatMap((b) => labelledBillOf(b).issueLabels.map((l) => [l.checkId, l])),
    );
    expect(byCheck.get("chk_cal-03")!.lineIds).toEqual([]);
    expect(byCheck.get("chk_cal-07")!.lineIds).toEqual([]);
    expect(byCheck.get("chk_dup-01")!.lineIds).toHaveLength(2);
    expect(byCheck.get("chk_cal-01")!.lineIds).toHaveLength(1);
    expect(byCheck.get("chk_los-01")!.lineIds).toHaveLength(1);
    expect(byCheck.get("chk_los-03")!.lineIds).toHaveLength(1);
  });
});

describe("generator: the files", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "accuracy-gen-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writes a test set the runner's schemas accept, outside the repository", async () => {
    expect(path.relative(REPO_ROOT, dir).startsWith("..")).toBe(true);
    const ids = await writeTestSet(dir, 15, SEED);
    const manifest = readManifest(await readFile(path.join(dir, "manifest.json")));
    if (!manifest.ok) throw new Error("manifest refused");
    expect(manifest.manifest.testBillIds).toEqual(ids);
    for (const id of ids) {
      const billDir = path.join(dir, "bills", id);
      const listing = await listBillFolder(billDir);
      if (!listing.ok) throw new Error(listing.reason);
      const read = await readBillFiles(billDir, id, listing.files);
      expect({ id, ok: read.ok }).toEqual({ id, ok: true });
      const inputs = JSON.parse(
        await readFile(path.join(billDir, "generator-inputs.json"), "utf8"),
      );
      expect(GeneratorInputs.safeParse(inputs).success).toBe(true);
      const labelled = JSON.parse(await readFile(path.join(billDir, "labelled-bill.json"), "utf8"));
      expect(LabelledBillFile.safeParse(labelled).success).toBe(true);
    }
  });

  it("marks every bill as synthetic in its pages and its bill number", () => {
    const inputs = inputsFor(SEED, PDF);
    expect(inputs.bill.billNumber).toMatch(/^SYN-/);
    const page = Buffer.from(billFiles(inputs).get("pages/page-01.pdf")!).toString("latin1");
    expect(page).toContain("SYNTHETIC TEST BILL");
  });
});

describe("generator: helpers", () => {
  it("prints rupees with Indian grouping", () => {
    expect(formatInr(12_000_000)).toBe("1,20,000.00");
    expect(formatInr(250_000)).toBe("2,500.00");
    expect(formatInr(2_000)).toBe("20.00");
    expect(formatInr(-5)).toBe("-0.05");
    expect(formatInr(1_234_567_800)).toBe("1,23,45,678.00");
  });

  it("counts days of stay inclusively", () => {
    expect(stayDays("2026-09-01", "2026-09-01")).toBe(1);
    expect(stayDays("2026-09-01", "2026-09-04")).toBe(4);
  });
});
