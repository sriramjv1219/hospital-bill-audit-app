import "server-only";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { BILL_FILES, GeneratorInputs } from "../model/billFiles";
import { listBillFolder } from "./listing";

/*
 * The synthetic proof (security-design.md section 2.2; plan Step 7). A bill is admitted only if every
 * one of its files is exactly what the generator built into this image makes from the bill's own
 * `generator-inputs.json`. The proof regenerates the bill into `<regenRoot>/<testBillId>/`, compares
 * the two file lists and then every byte, and always deletes the regenerated copy, pass or fail.
 * There is no setting, flag or manifest field that skips it: every bill read goes through here.
 */

/** Makes every file of a bill from its inputs, by path in the bill folder. */
export type Regenerate = (inputs: GeneratorInputs) => ReadonlyMap<string, Uint8Array>;

/** Why the synthetic proof refused a bill (NFR7.3; section 2.2). */
export type ProofRefusal =
  | "extra-file"
  | "missing-file"
  | "not-synthetic"
  | "unknown-generator"
  | "not-regular-file"
  | "bad-file";

/** The synthetic proof of one bill: passed, or refused with its reason (NFR7.3). */
export type Proof =
  | {
      readonly ok: true;
      readonly files: readonly string[];
      readonly macFilesSkipped: number;
      readonly inputs: GeneratorInputs;
    }
  | { readonly ok: false; readonly reason: ProofRefusal; readonly path?: string };

/** The synthetic proof's input: the bill's files and the regenerator (NFR7.3; section 2.2). */
export interface ProofInput {
  /** The bill's folder in the test set. */
  readonly billDir: string;
  /** The bill's test-bill ID, as the manifest lists it. */
  readonly testBillId: string;
  /** The folder regenerated copies are written under (`/reader-tmp/regen` in the container). */
  readonly regenRoot: string;
  /** The generator version built into this image. */
  readonly generatorVersion: string;
  /** The generator built into this image. */
  readonly regenerate: Regenerate;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

/** Reads the inputs file: the version first, then the strict schema. */
async function readInputs(
  input: ProofInput,
): Promise<{ ok: true; inputs: GeneratorInputs } | { ok: false; reason: ProofRefusal }> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path.join(input.billDir, BILL_FILES.inputs), "utf8"));
  } catch {
    return { ok: false, reason: "bad-file" };
  }
  const version =
    typeof raw === "object" && raw !== null
      ? (raw as Record<string, unknown>).generatorVersion
      : "";
  if (version !== input.generatorVersion) return { ok: false, reason: "unknown-generator" };
  const parsed = GeneratorInputs.safeParse(raw);
  if (!parsed.success || parsed.data.testBillId !== input.testBillId) {
    return { ok: false, reason: "bad-file" };
  }
  return { ok: true, inputs: parsed.data };
}

/** Compares the bill folder with its regenerated copy, file list first, then every byte. */
async function compare(
  billDir: string,
  regenDir: string,
  files: readonly string[],
  expected: readonly string[],
): Promise<{ ok: true } | { ok: false; reason: ProofRefusal; path: string }> {
  const want = new Set(expected);
  const extra = files.find((f) => !want.has(f));
  if (extra !== undefined) return { ok: false, reason: "extra-file", path: extra };
  const have = new Set(files);
  const missing = expected.find((f) => !have.has(f));
  if (missing !== undefined) return { ok: false, reason: "missing-file", path: missing };
  for (const file of expected) {
    const [given, made] = await Promise.all([
      readFile(path.join(billDir, file)),
      readFile(path.join(regenDir, file)),
    ]);
    if (!sameBytes(given, made)) return { ok: false, reason: "not-synthetic", path: file };
  }
  return { ok: true };
}

/** Runs the synthetic proof on one bill folder. */
export async function proveSynthetic(input: ProofInput): Promise<Proof> {
  const listing = await listBillFolder(input.billDir);
  if (!listing.ok) return { ok: false, reason: listing.reason };
  if (!listing.files.includes(BILL_FILES.inputs)) {
    return { ok: false, reason: "missing-file", path: BILL_FILES.inputs };
  }
  const read = await readInputs(input);
  if (!read.ok) return { ok: false, reason: read.reason, path: BILL_FILES.inputs };

  const regenDir = path.join(input.regenRoot, input.testBillId);
  try {
    await rm(regenDir, { recursive: true, force: true });
    const made = input.regenerate(read.inputs);
    for (const [relative, bytes] of made) {
      const target = path.join(regenDir, relative);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
    const expected = [...made.keys()].sort();
    const result = await compare(input.billDir, regenDir, listing.files, expected);
    if (!result.ok) return result;
    return {
      ok: true,
      files: listing.files,
      macFilesSkipped: listing.macFilesSkipped,
      inputs: read.inputs,
    };
  } finally {
    await rm(regenDir, { recursive: true, force: true });
  }
}
