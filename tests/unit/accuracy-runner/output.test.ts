// Steps 5 and 6: writing a run's files and the launcher's clean-up (security-design.md sections 5
// and 8; NFR6.1, NFR7.4, NFR7.5, NFR8.2). Every folder is made up under the system temp directory.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { canonicalJson, canonicalJsonBytes } from "@/scripts/lib/canonical-json";
import { AccuracyRunResult } from "@/contracts/server/schemas/shapes";
import {
  cleanOutput,
  pruneReports,
  removeLeftovers,
} from "@/units/accuracy-runner/launcher/cleanup";
import { sha256Hex, writeAtomic } from "@/units/accuracy-runner/shared/files";
import {
  DETAIL_REPORT_FILE,
  LOCAL_ONLY_DIR,
  RESULT_FILE,
  RUN_LOG_FILE,
  writeDetailReport,
  writeResultFile,
  writeRunLog,
} from "@/units/accuracy-runner/runner/output/runFolder";
import {
  RunFailure,
  pathForThrown,
  reasonForThrown,
} from "@/units/accuracy-runner/runner/output/safeOutput";
import * as S from "./samples";

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "accuracy-output-"));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const result = () => ({
  schemaVersion: 1,
  runId: "run-1",
  ranAt: "2026-12-01T10:05:00Z",
  readerName: "recorded-output",
  readerVersion: "1",
  promptOrModelVersion: "1",
  ruleLibraryVersion: "fixture-1",
  referenceDataVersions: { "nppa-ceilings": "1", "device-caps": "1" },
  serviceApproved: false,
  perBill: [{ testBillId: S.BILL_A, lineAccuracy: 0.5, format: "pdf" }],
  lineAccuracyPdf: 0.5,
  lineAccuracyPhoto: 0,
  perCheck: [
    { checkId: "chk_cal-01", billsWithError: 1, billsWithout: 0, precision: 1, missedIssueRate: 0 },
  ],
  coverage: {
    byState: { karnataka: 1 },
    byHospitalType: { private: 1 },
    byProcedure: { "fever-care": 1 },
    byFormat: { pdf: 1 },
    byCaptureQuality: { digital: 1 },
  },
});

describe("canonical JSON (sections 5.2 and 9; NFR6.1)", () => {
  it("gives the same bytes whatever the key order, at every level", () => {
    const a = { b: 1, a: { d: [{ y: 1, x: 2 }], c: "x" } };
    const b = { a: { c: "x", d: [{ x: 2, y: 1 }] }, b: 1 };
    expect(canonicalJsonBytes(a)).toEqual(canonicalJsonBytes(b));
    expect(canonicalJson(a)).toBe(
      '{\n  "a": {\n    "c": "x",\n    "d": [\n      {\n        "x": 2,\n        "y": 1\n      }\n    ]\n  },\n  "b": 1\n}\n',
    );
  });

  it("leaves out undefined values and keeps arrays in order", () => {
    expect(canonicalJson({ z: undefined, a: [3, 1, 2] })).toBe(
      '{\n  "a": [\n    3,\n    1,\n    2\n  ]\n}\n',
    );
  });
});

describe("writing through a temporary name (section 5.2)", () => {
  it("writes the final file and leaves no .partial", async () => {
    const target = path.join(tmp, "file.json");
    await writeAtomic(target, new TextEncoder().encode("{}"));
    expect(await readdir(tmp)).toEqual(["file.json"]);
  });

  it("leaves only the .partial file when the run stops before the rename", async () => {
    const target = path.join(tmp, "file.json");
    const stop = async () => {
      throw new Error("stopped");
    };
    await expect(writeAtomic(target, new TextEncoder().encode("{}"), stop)).rejects.toThrow();
    expect(await readdir(tmp)).toEqual(["file.json.partial"]);
  });
});

describe("the result file (NFR7.4, NFR7.5)", () => {
  it("writes a file the shared schema accepts, with a fingerprint equal to a fresh hash", async () => {
    const written = await writeResultFile(tmp, result());
    expect(written.ok).toBe(true);
    const bytes = await readFile(path.join(tmp, RESULT_FILE));
    if (written.ok) {
      expect(written.fingerprint).toBe(createHash("sha256").update(bytes).digest("hex"));
      expect(written.fingerprint).toBe(sha256Hex(written.bytes));
    }
    expect(AccuracyRunResult.safeParse(JSON.parse(bytes.toString("utf8"))).success).toBe(true);
  });

  it("writes the same bytes for objects with keys in a different order", async () => {
    const a = await writeResultFile(tmp, result());
    const reordered = Object.fromEntries(Object.entries(result()).reverse());
    const b = await writeResultFile(tmp, reordered);
    expect(a.ok && b.ok && a.fingerprint === b.fingerprint).toBe(true);
  });

  it("writes no file for a result with an extra field or a bad value: invalid-result", async () => {
    expect(await writeResultFile(tmp, { ...result(), lineText: "Room charges" })).toEqual({
      ok: false,
      reason: "invalid-result",
      path: "(root)",
    });
    expect(await writeResultFile(tmp, { ...result(), lineAccuracyPdf: 1.5 })).toEqual({
      ok: false,
      reason: "invalid-result",
      path: "lineAccuracyPdf",
    });
    expect(await readdir(tmp)).toEqual([]);
  });

  it("writes the detailed report only under local-only/, and the run log beside the result", async () => {
    await writeDetailReport(tmp, S.detailReport() as never);
    await writeRunLog(tmp, S.runLog() as never);
    expect(existsSync(path.join(tmp, LOCAL_ONLY_DIR, DETAIL_REPORT_FILE))).toBe(true);
    expect(existsSync(path.join(tmp, DETAIL_REPORT_FILE))).toBe(false);
    expect(existsSync(path.join(tmp, RUN_LOG_FILE))).toBe(true);
    await expect(writeRunLog(tmp, { ...S.runLog(), lineText: "x" } as never)).rejects.toThrow();
  });
});

describe("safe output (section 8)", () => {
  it("reduces anything thrown to a reason code", () => {
    expect(reasonForThrown(new Error("Canary Patient Zeta"))).toBe("internal-error");
    expect(reasonForThrown("Canary line item omega")).toBe("internal-error");
    expect(reasonForThrown(new RunFailure("bad-manifest", "testBillIds[2]"))).toBe("bad-manifest");
    expect(pathForThrown(new RunFailure("bad-manifest", "testBillIds[2]"))).toBe("testBillIds[2]");
    expect(pathForThrown(new Error("x"))).toBeUndefined();
  });
});

describe("the launcher's clean-up (section 5.4)", () => {
  const run = (id: string) => path.join(tmp, "runs", id);
  const put = async (file: string, content: string) => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  };
  const report = (ids: string[]) =>
    JSON.stringify({
      schemaVersion: 1,
      runId: "run",
      bills: ids.map((testBillId) => ({
        testBillId,
        missedLines: [],
        extraLines: [],
        wrongFindings: [],
        missedIssues: [],
      })),
    });
  const manifestBytes = (ids: string[]) =>
    new TextEncoder().encode(JSON.stringify(S.manifest(ids)));

  it("removes left-over .partial files and the result file of an incomplete run", async () => {
    await put(path.join(run("r1"), RESULT_FILE), "{}");
    await put(path.join(run("r1"), RUN_LOG_FILE), JSON.stringify({ complete: true }));
    await put(path.join(run("r2"), RESULT_FILE), "{}");
    await put(path.join(run("r2"), `${RESULT_FILE}.partial`), "{}");
    await put(path.join(run("r3"), RESULT_FILE), "{}");
    await put(path.join(run("r3"), RUN_LOG_FILE), JSON.stringify({ complete: false }));
    await put(path.join(run("r4"), RESULT_FILE), "{}");
    await put(path.join(run("r4"), RUN_LOG_FILE), "{broken");
    await put(path.join(run("r1"), LOCAL_ONLY_DIR, `${DETAIL_REPORT_FILE}.partial`), "{}");
    expect(await removeLeftovers(tmp)).toEqual({ partialsRemoved: 2, resultsRemoved: 3 });
    expect(existsSync(path.join(run("r1"), RESULT_FILE))).toBe(true);
    for (const r of ["r2", "r3", "r4"])
      expect(existsSync(path.join(run(r), RESULT_FILE))).toBe(false);
    expect(await readdir(path.join(run("r1"), LOCAL_ONLY_DIR))).toEqual([]);
  });

  it("does nothing when there is no runs folder, and leaves links there alone", async () => {
    expect(await removeLeftovers(tmp)).toEqual({ partialsRemoved: 0, resultsRemoved: 0 });
    await put(path.join(tmp, "elsewhere", RESULT_FILE), "{}");
    await mkdir(path.join(tmp, "runs"));
    await symlink(path.join(tmp, "elsewhere"), run("linked"));
    expect(await removeLeftovers(tmp)).toEqual({ partialsRemoved: 0, resultsRemoved: 0 });
    expect(existsSync(path.join(tmp, "elsewhere", RESULT_FILE))).toBe(true);
  });

  it("prunes a withdrawn bill's entries from older reports and keeps the rest", async () => {
    const file = path.join(run("r1"), LOCAL_ONLY_DIR, DETAIL_REPORT_FILE);
    await put(file, report([S.BILL_A, S.BILL_B, S.BILL_C]));
    const kept = path.join(run("r2"), LOCAL_ONLY_DIR, DETAIL_REPORT_FILE);
    await put(kept, report([S.BILL_A]));
    const before = await readFile(kept);
    const pruned = await pruneReports(tmp, manifestBytes([S.BILL_A, S.BILL_C]));
    expect(pruned).toEqual({ reportsPruned: 1, reportsRemoved: 0, billEntriesRemoved: 1 });
    const after = JSON.parse(await readFile(file, "utf8")) as { bills: { testBillId: string }[] };
    expect(after.bills.map((b) => b.testBillId)).toEqual([S.BILL_A, S.BILL_C]);
    expect(await readFile(kept)).toEqual(before);
    expect(existsSync(`${file}.partial`)).toBe(false);
  });

  it("deletes a report it cannot read, so no withdrawn content can outlive the manifest", async () => {
    const file = path.join(run("r1"), LOCAL_ONLY_DIR, DETAIL_REPORT_FILE);
    await put(file, "{not json");
    expect(await pruneReports(tmp, manifestBytes([S.BILL_A]))).toMatchObject({ reportsRemoved: 1 });
    expect(existsSync(file)).toBe(false);
  });

  it("skips pruning with prune-skipped-bad-manifest when the manifest is bad or missing", async () => {
    const file = path.join(run("r1"), LOCAL_ONLY_DIR, DETAIL_REPORT_FILE);
    await put(file, report([S.BILL_A, S.BILL_B]));
    const bad = new TextEncoder().encode(JSON.stringify({ ...S.manifest(), extra: 1 }));
    const cleaned = await cleanOutput(tmp, bad);
    expect(cleaned.skipped).toBe("prune-skipped-bad-manifest");
    expect(cleaned.billEntriesRemoved).toBe(0);
    expect((await pruneReports(tmp, undefined)).skipped).toBe("prune-skipped-bad-manifest");
    expect(JSON.parse(await readFile(file, "utf8")).bills).toHaveLength(2);
  });
});
