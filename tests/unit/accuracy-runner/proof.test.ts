// The synthetic proof (accuracy-runner plan Step 8, "Proof"; security-design.md section 2.2). Every
// bill is made up for software tests and written under the OS temp folder, never in the repository.
import { mkdtemp, readdir, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { canonicalJsonBytes } from "@/scripts/lib/canonical-json";
import { billFiles } from "@/scripts/synthetic-bills/testset/bill";
import { inputsFor } from "@/scripts/synthetic-bills/testset/inputs";
import { GENERATOR_VERSION } from "@/scripts/synthetic-bills/testset/version";
import { writeTestSet } from "@/scripts/synthetic-bills/testset/writer";
import { proveSynthetic, type ProofInput } from "@/units/accuracy-runner/runner/testset/proof";

jest.setTimeout(60_000);

const SEED = 9;
const PHOTO_BILL = 7; // a good photo, with a page image

let root: string;
let regenRoot: string;
let ids: string[];

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "accuracy-proof-set-"));
  regenRoot = await mkdtemp(path.join(os.tmpdir(), "accuracy-proof-regen-"));
  ids = await writeTestSet(root, PHOTO_BILL + 1, SEED);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(regenRoot, { recursive: true, force: true });
});

const billId = () => inputsFor(SEED, PHOTO_BILL).testBillId;
const billDir = () => path.join(root, "bills", billId());
const input = (over: Partial<ProofInput> = {}): ProofInput => ({
  billDir: billDir(),
  testBillId: billId(),
  regenRoot,
  generatorVersion: GENERATOR_VERSION,
  regenerate: billFiles,
  ...over,
});

async function flipByte(relative: string, at?: number): Promise<void> {
  const file = path.join(billDir(), relative);
  const bytes = Buffer.from(await readFile(file));
  const i = at ?? Math.floor(bytes.length / 2);
  bytes[i] = bytes[i] ^ 0x01;
  await writeFile(file, bytes);
}

async function regenLeftovers(): Promise<string[]> {
  return readdir(regenRoot);
}

describe("synthetic proof", () => {
  it("accepts a generated bill and leaves no regenerated copy", async () => {
    expect(ids).toContain(billId());
    const proof = await proveSynthetic(input());
    expect(proof.ok).toBe(true);
    if (proof.ok) {
      expect(proof.files).toEqual([...billFiles(inputsFor(SEED, PHOTO_BILL)).keys()].sort());
      expect(proof.inputs.testBillId).toBe(billId());
    }
    expect(await regenLeftovers()).toEqual([]);
  });

  it("accepts every bill of a set", async () => {
    for (const id of ids) {
      const proof = await proveSynthetic(
        input({ billDir: path.join(root, "bills", id), testBillId: id }),
      );
      expect({ id, ok: proof.ok }).toEqual({ id, ok: true });
    }
  });

  it.each([
    ["a page", "pages/page-01.png"],
    ["answer-key.json", "answer-key.json"],
    ["coverage.json", "coverage.json"],
  ])("refuses one changed byte in %s as not-synthetic", async (_name, relative) => {
    await flipByte(relative);
    expect(await proveSynthetic(input())).toEqual({
      ok: false,
      reason: "not-synthetic",
      path: relative,
    });
    expect(await regenLeftovers()).toEqual([]);
  });

  it("refuses one changed issue label in labelled-bill.json as not-synthetic", async () => {
    const file = path.join(billDir(), "labelled-bill.json");
    const labelled = JSON.parse(await readFile(file, "utf8"));
    labelled.issueLabels[0].lineIds = [];
    await writeFile(file, canonicalJsonBytes(labelled));
    expect(await proveSynthetic(input())).toEqual({
      ok: false,
      reason: "not-synthetic",
      path: "labelled-bill.json",
    });
  });

  it("refuses an extra file", async () => {
    await writeFile(path.join(billDir(), "notes.txt"), "made up");
    expect(await proveSynthetic(input())).toEqual({
      ok: false,
      reason: "extra-file",
      path: "notes.txt",
    });
    expect(await regenLeftovers()).toEqual([]);
  });

  it("refuses a missing file", async () => {
    await unlink(path.join(billDir(), "coverage.json"));
    expect(await proveSynthetic(input())).toEqual({
      ok: false,
      reason: "missing-file",
      path: "coverage.json",
    });
  });

  it("refuses a missing generator-inputs.json without regenerating", async () => {
    await unlink(path.join(billDir(), "generator-inputs.json"));
    const regenerate = jest.fn(billFiles);
    expect(await proveSynthetic(input({ regenerate }))).toEqual({
      ok: false,
      reason: "missing-file",
      path: "generator-inputs.json",
    });
    expect(regenerate).not.toHaveBeenCalled();
  });

  it("refuses an unknown generator version without regenerating", async () => {
    const regenerate = jest.fn(billFiles);
    const proof = await proveSynthetic(input({ generatorVersion: "accuracy-gen-0", regenerate }));
    expect(proof).toEqual({
      ok: false,
      reason: "unknown-generator",
      path: "generator-inputs.json",
    });
    expect(regenerate).not.toHaveBeenCalled();
  });

  it("refuses inputs that fail their schema or name another bill as bad-file", async () => {
    const file = path.join(billDir(), "generator-inputs.json");
    const inputs = JSON.parse(await readFile(file, "utf8"));
    await writeFile(file, canonicalJsonBytes({ ...inputs, extra: 1 }));
    expect((await proveSynthetic(input())).ok).toBe(false);
    await writeFile(file, "not json");
    expect(await proveSynthetic(input())).toMatchObject({ ok: false, reason: "bad-file" });
    await writeFile(file, canonicalJsonBytes(inputs));
    const other = ids.find((id) => id !== billId())!;
    expect(await proveSynthetic(input({ testBillId: other }))).toMatchObject({
      ok: false,
      reason: "bad-file",
    });
  });

  it("refuses a link inside the bill folder as not-regular-file", async () => {
    await symlink(path.join(billDir(), "coverage.json"), path.join(billDir(), "copy.json"));
    expect(await proveSynthetic(input())).toEqual({ ok: false, reason: "not-regular-file" });
  });

  it("skips and counts the files the Mac adds", async () => {
    await writeFile(path.join(billDir(), ".DS_Store"), "made up");
    await writeFile(path.join(billDir(), "pages", "._page-01.png"), "made up");
    const proof = await proveSynthetic(input());
    expect(proof).toMatchObject({ ok: true, macFilesSkipped: 2 });
  });

  it("removes the regenerated copy when the generator throws", async () => {
    const regenerate = () => {
      throw new Error("generator failed");
    };
    await expect(proveSynthetic(input({ regenerate }))).rejects.toThrow("generator failed");
    expect(await regenLeftovers()).toEqual([]);
  });
});
