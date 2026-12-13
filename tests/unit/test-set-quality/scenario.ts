// Scenario builders for the Bolt 24 business-logic tests (code-generation Step 20): staff accounts,
// a test residency decision, a consented bill with its redacted pages and a checked bill ready for
// labelling. "Real" bills here are synthetic stand-in pages registered as consented under a test
// decision (functional-spec section 8). Synthetic data only.
import { readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { StaffId, TestBillId, UploadId } from "@/contracts/types/ids";
import type { SubmitLabelsInput } from "@/contracts/types/interfaces/units";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import { envelopeFor, pagesOf, syntheticInputs } from "./fixtures/envelopes";
import { makeHarness, type Harness } from "./harness";

export const OPS_A = "stf_OPSAAAAAAAAAAAAAAAAAAA" as StaffId;
export const OPS_B = "stf_OPSBBBBBBBBBBBBBBBBBBB" as StaffId;
export const ADMIN = "stf_ADMINAAAAAAAAAAAAAAAAA" as StaffId;
export const SUPPORT = "stf_SUPPORTAAAAAAAAAAAAAAA" as StaffId;

export const COVERAGE = {
  documentFormat: "pdf",
  captureQuality: "digital",
  indianState: "kerala",
  hospitalType: "private",
  procedureType: "appendectomy",
  billType: "final",
  hasDischargeSummary: true,
} as const;

const FIXTURES = path.join(process.cwd(), "tests/fixtures/synthetic/test-set-quality");

/** A committed synthetic fixture file. */
export function fixture(relative: string): Uint8Array {
  return new Uint8Array(readFileSync(path.join(FIXTURES, relative)));
}

/** The harness with ops A and B, a domain admin and a support account. */
export function scenario(overrides: Parameters<typeof makeHarness>[0] = {}): Harness {
  const h = makeHarness(overrides);
  h.access
    .grant(OPS_A, "ops")
    .grant(OPS_B, "ops")
    .grant(ADMIN, "domain-admin")
    .grant(SUPPORT, "support");
  return h;
}

/** Records the test set-up residency decision (not production). */
export async function decide(h: Harness): Promise<void> {
  const d = await h.unit.recordTestSetupDecision(OPS_A);
  if (!d.ok) throw new Error(`decision: ${d.error.code}`);
}

let code = 0;
/** A new written consent with a fresh made-up reference code. */
export function newConsent() {
  code += 1;
  return {
    new: {
      consentKind: "personal-network-written" as const,
      givenOn: "2026-12-01",
      referenceCode: `SYNREF${String(code).padStart(4, "0")}`,
      collectedBy: OPS_A,
    },
  };
}

/** Registers a consented bill (a decision must be in force). */
export async function registerConsented(h: Harness, by: StaffId = OPS_A): Promise<TestBillId> {
  const r = await h.unit.registerTestBill({
    staffId: by,
    source: "consented",
    consent: newConsent(),
    coverage: COVERAGE,
  });
  if (!r.ok) throw new Error(`register: ${r.error.code}`);
  return r.value.testBillId;
}

/** Uploads one page in 4 MiB chunks and completes it; answers the completion. */
export async function uploadPage(
  h: Harness,
  testBillId: TestBillId,
  pageNumber: number,
  bytes: Uint8Array,
  format: "pdf" | "png",
  by: StaffId = OPS_A,
) {
  const chunkCount = Math.ceil(bytes.byteLength / CHUNK_SIZE);
  const created = await h.unit.createUpload({
    staffId: by,
    testBillId,
    pageNumber,
    format,
    totalBytes: bytes.byteLength,
    chunkCount,
  });
  if (!created.ok) return created;
  const uploadId: UploadId = created.value.uploadId;
  for (let n = 1; n <= chunkCount; n += 1) {
    const put = await h.unit.putChunk({
      staffId: by,
      testBillId,
      uploadId,
      n,
      bytes: bytes.subarray((n - 1) * CHUNK_SIZE, n * CHUNK_SIZE),
    });
    if (!put.ok) return put;
  }
  return h.unit.completeUpload({ staffId: by, testBillId, uploadId });
}

/** A consented bill with every page of synthetic bill `index` uploaded as PNG by ops A. */
export async function redactedBill(h: Harness, index = 0): Promise<TestBillId> {
  const id = await registerConsented(h);
  for (const p of pagesOf(index)) {
    const done = await uploadPage(h, id, p, fixture("pages/page-01.png"), "png");
    if (!done.ok) throw new Error(`upload: ${done.error.code}`);
  }
  return id;
}

/** A consented bill in the set: redacted by ops A, checked by ops B. */
export async function inSetBill(h: Harness, index = 0): Promise<TestBillId> {
  const id = await redactedBill(h, index);
  const checked = await h.unit.confirmIdentifierCheck({
    staffId: OPS_B,
    testBillId: id,
    outcome: "no-identifier",
  });
  if (!checked.ok) throw new Error(`check: ${checked.error.code}`);
  return id;
}

/** The label envelope of synthetic bill `index`, relabelled to `id`. */
export function labelFor(id: TestBillId, index = 0): LabelEnvelope {
  // The envelope builder types check IDs as plain strings; the schema brands them.
  return envelopeFor(id, index) as unknown as LabelEnvelope;
}

/** A label envelope as `submitLabels` takes it. */
export type LabelEnvelope = SubmitLabelsInput["labels"];

/** A synthetic bill's registration input, with a made-up answer-key fingerprint. */
export function syntheticBill(index: number) {
  const inputs = syntheticInputs(index, 40);
  return {
    testBillId: inputs.testBillId as TestBillId,
    coverage: COVERAGE,
    answerKey: {
      fingerprint: createHash("sha256").update(`answer-key-${index}`).digest("hex"),
      generatorVersion: "accuracy-gen-1",
    },
  };
}
