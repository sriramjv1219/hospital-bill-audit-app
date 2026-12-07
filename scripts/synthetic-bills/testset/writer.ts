/**
 * The synthetic test-set writer (accuracy-runner TS-6; plan Step 7): makes N bills and the manifest
 * from one seed. Layout of the test-set folder:
 *
 *   manifest.json                  the current bills (the runner's shared manifest schema)
 *   bills/<testBillId>/...         every file of one bill (security-design.md section 2.1)
 *
 * Every value is invented for software tests; no real or redacted bill is ever written.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { canonicalJsonBytes } from "../../lib/canonical-json";
import { billFiles } from "./bill";
import { inputsFor, type GeneratorInputs } from "./inputs";

/** The notice of a synthetic manifest (the runner's manifest schema requires it exactly). */
export const SYNTHETIC_NOTICE = "SYNTHETIC - NOT REAL DATA - made up for software tests";

/** The inputs of every bill of a set of `count` bills made from `seed`, in bill order. */
export function setInputs(count: number, seed: number): GeneratorInputs[] {
  return Array.from({ length: count }, (_, i) => inputsFor(seed, i));
}

/** The manifest of a set: its test-bill IDs, sorted. */
export function manifestOf(inputs: readonly GeneratorInputs[]) {
  return {
    schemaVersion: 1,
    notice: SYNTHETIC_NOTICE,
    testBillIds: inputs.map((i) => i.testBillId).sort(),
  };
}

/** Writes a set of `count` bills made from `seed` into `out`; returns the test-bill IDs. */
export async function writeTestSet(out: string, count: number, seed: number): Promise<string[]> {
  const inputs = setInputs(count, seed);
  for (const bill of inputs) {
    const dir = path.join(out, "bills", bill.testBillId);
    for (const [relative, bytes] of billFiles(bill)) {
      await mkdir(path.dirname(path.join(dir, relative)), { recursive: true });
      await writeFile(path.join(dir, relative), bytes);
    }
  }
  const manifest = manifestOf(inputs);
  await writeFile(path.join(out, "manifest.json"), canonicalJsonBytes(manifest));
  return manifest.testBillIds;
}
