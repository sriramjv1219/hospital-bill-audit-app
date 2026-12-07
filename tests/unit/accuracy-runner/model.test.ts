// Steps 3 and 4: the strict schemas of the accuracy runner (security-design.md sections 2.1, 3, 5.3
// and 5.4; NFR7.3, NFR8.1). Each refuses an unknown field and an unknown version, at the top level
// and nested. Synthetic values only.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { Manifest, readManifest } from "@/units/accuracy-runner/shared/manifest";
import { REASON_CODES, isReasonCode } from "@/units/accuracy-runner/shared/reasons";
import { failingPath } from "@/units/accuracy-runner/shared/schemaPath";
import {
  AnswerKeyFile,
  CoverageFile,
  GeneratorInputs,
  LabelledBillFile,
} from "@/units/accuracy-runner/runner/model/billFiles";
import { DetailReport, RunLog } from "@/units/accuracy-runner/runner/model/runLog";
import * as S from "./samples";

type Sample = Record<string, unknown>;
const clone = <T>(v: T): T => structuredClone(v);

/** Each schema with a valid sample and a way to reach one nested object in it. */
const CASES: [string, z.ZodType, () => Sample, (s: Sample) => Record<string, unknown>][] = [
  ["manifest", Manifest, S.manifest, (s) => s],
  [
    "generator-inputs.json",
    GeneratorInputs,
    S.inputs,
    (s) => (s as never as { bill: Sample }).bill,
  ],
  [
    "answer-key.json",
    AnswerKeyFile,
    S.answerKey,
    (s) => (s as never as { pages: { lines: Sample[] }[] }).pages[0].lines[0],
  ],
  ["coverage.json", CoverageFile, S.coverage, (s) => s],
  [
    "labelled-bill.json",
    LabelledBillFile,
    S.labelledFile,
    (s) => (s as never as { issueLabels: Sample[] }).issueLabels[0],
  ],
  ["run log", RunLog, S.runLog, (s) => (s as never as { timing: Sample }).timing],
  [
    "detailed report",
    DetailReport,
    S.detailReport,
    (s) => (s as never as { bills: Sample[] }).bills[0],
  ],
];

describe("the strict schemas (NFR7.3)", () => {
  it.each(CASES)("%s: accepts its valid sample", (_name, schema, sample) => {
    expect(schema.safeParse(sample()).success).toBe(true);
  });

  it.each(CASES)("%s: refuses an unknown top-level field", (_name, schema, sample) => {
    expect(schema.safeParse({ ...sample(), extra: 1 }).success).toBe(false);
  });

  it.each(CASES)("%s: refuses an unknown nested field", (_name, schema, sample, nested) => {
    const s = clone(sample());
    nested(s).extra = 1;
    expect(schema.safeParse(s).success).toBe(false);
  });

  it.each(CASES)("%s: refuses an unknown version", (_name, schema, sample) => {
    expect(schema.safeParse({ ...sample(), schemaVersion: 2 }).success).toBe(false);
    const missing: Sample = { ...sample() };
    delete missing.schemaVersion;
    expect(schema.safeParse(missing).success).toBe(false);
  });
});

describe("capture quality fits the format (section 2.1)", () => {
  it.each([
    ["pdf", "digital", true],
    ["pdf", "good", false],
    ["pdf", "poor", false],
    ["photo", "digital", false],
    ["photo", "good", true],
    ["photo", "poor", true],
  ])("coverage %s with %s: %s", (format, quality, accepted) => {
    expect(
      CoverageFile.safeParse({ ...S.coverage(), format, captureQuality: quality }).success,
    ).toBe(accepted);
  });

  it("generator inputs need photo settings for a photo and none for a PDF", () => {
    const photo = { ...S.inputs(), format: "photo", captureQuality: "good" };
    expect(GeneratorInputs.safeParse(photo).success).toBe(false);
    const settings = { skewDegrees: 0.6, specks: 0.002, dropout: 0.01 };
    expect(GeneratorInputs.safeParse({ ...photo, capture: settings }).success).toBe(true);
    expect(GeneratorInputs.safeParse({ ...S.inputs(), capture: settings }).success).toBe(false);
  });
});

describe("the manifest (section 3; NFR16.2)", () => {
  const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));

  it("reads a valid manifest and returns its SHA-256", () => {
    const read = readManifest(bytes(S.manifest()));
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses unsorted or repeated IDs with the failing path, never the value", () => {
    expect(readManifest(bytes(S.manifest([S.BILL_B, S.BILL_A])))).toEqual({
      ok: false,
      reason: "bad-manifest",
      path: "testBillIds[1]",
    });
    expect(readManifest(bytes(S.manifest([S.BILL_A, S.BILL_A]))).ok).toBe(false);
  });

  it("refuses a file that is not JSON, and a missing notice", () => {
    expect(readManifest(new TextEncoder().encode("{oops"))).toEqual({
      ok: false,
      reason: "bad-manifest",
      path: "(file)",
    });
    const noNotice: Sample = { ...S.manifest() };
    delete noNotice.notice;
    expect(readManifest(bytes(noNotice)).ok).toBe(false);
  });
});

describe("the run log holds no bill content (NFR8.1)", () => {
  it("cannot be built with a bill-content field, at the top or in a bill entry", () => {
    expect(RunLog.safeParse({ ...S.runLog(), lineText: "Room charges" }).success).toBe(false);
    const log = clone(S.runLog()) as unknown as { bills: Sample[] };
    log.bills[0].description = "Room charges";
    expect(RunLog.safeParse(log).success).toBe(false);
  });

  it("refuses free text in a label field", () => {
    const log = clone(S.runLog());
    log.bills[1].path = "Patient name: Test Patient Alpha";
    expect(RunLog.safeParse(log).success).toBe(false);
  });

  it("has a fingerprint exactly when complete, and a failure exactly when not", () => {
    const failed = { ...S.runLog(), complete: false, fingerprint: undefined };
    expect(RunLog.safeParse(failed).success).toBe(false);
    expect(RunLog.safeParse({ ...failed, failure: "bad-snapshot" }).success).toBe(true);
    expect(RunLog.safeParse({ ...S.runLog(), failure: "bad-snapshot" }).success).toBe(false);
  });
});

describe("failing paths (section 8)", () => {
  it("names the failing field by path only", () => {
    const parsed = AnswerKeyFile.safeParse({
      ...S.answerKey(),
      pages: [{ pageNumber: 1, file: "pages/page-01.pdf", lines: [{ cells: 5, features: [] }] }],
    });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(failingPath(parsed.error)).toBe("pages[0].lines[0].cells");
  });

  it("replaces a key taken from a file with [key]", () => {
    const parsed = z
      .record(z.string(), z.number())
      .safeParse({ "Patient: Test Patient Alpha": "x" });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(failingPath(parsed.error)).toBe("[key]");
    const root = z.number().safeParse("x");
    if (!root.success) expect(failingPath(root.error)).toBe("(root)");
  });
});

describe("the reason codes (plan Step 3)", () => {
  const ROOT = path.resolve(__dirname, "../../../units/accuracy-runner");
  const sources = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) return sources(full);
      return /\.ts$/.test(name) && !full.endsWith(path.join("shared", "reasons.ts")) ? [full] : [];
    });

  it("are each used in at least one place in the unit's code", () => {
    const code = sources(ROOT)
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");
    const unused = REASON_CODES.filter((reason) => !code.includes(`"${reason}"`));
    expect(unused).toEqual([]);
  });

  it("are recognised exactly", () => {
    expect(REASON_CODES.every(isReasonCode)).toBe(true);
    expect(isReasonCode("Bad-File")).toBe(false);
    expect(isReasonCode(3)).toBe(false);
  });
});
