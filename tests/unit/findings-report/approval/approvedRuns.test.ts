// The approved accuracy runs the release check reads (findings-report plan Step 25; cicd-pipeline
// section 1.1; R-04, R-17): `findingsReportExercised` counts only when exactly `true`, so a missing
// field fails closed. Made-up digests and run IDs only.
import {
  APPROVED_RUNS_FILE,
  findingsReportExercised,
  productionRealAllowed,
  readApprovedRuns,
} from "@/scripts/lib/approved-runs.mjs";

const DIGEST = "d".repeat(64);
const OTHER = "e".repeat(64);
const entry = (extra: Record<string, unknown> = {}) => ({
  runId: "run-synthetic-1",
  readerName: "recorded-output",
  readerVersion: "1",
  checkLogicDigest: DIGEST,
  findingsReportExercised: true,
  ...extra,
});

const missing = async () => {
  throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
};

describe("approved accuracy runs (R-04, R-17)", () => {
  it("names the founder's committed file", () => {
    expect(APPROVED_RUNS_FILE).toBe("accuracy/approved-runs.json");
  });

  it("treats a missing file as an empty list, so nothing is allowed", async () => {
    const runs = await readApprovedRuns("accuracy/approved-runs.json", missing);
    expect(runs).toEqual([]);
    expect(productionRealAllowed(runs, DIGEST)).toBe(false);
  });

  it("refuses with an empty list", async () => {
    expect(productionRealAllowed(await readApprovedRuns("f", async () => "[]"), DIGEST)).toBe(
      false,
    );
    expect(
      productionRealAllowed(await readApprovedRuns("f", async () => '{"runs":[]}'), DIGEST),
    ).toBe(false);
  });

  it("counts a missing or non-true findingsReportExercised as false (fails closed)", () => {
    const withoutField: Record<string, unknown> = entry();
    delete withoutField.findingsReportExercised;
    expect(findingsReportExercised(withoutField)).toBe(false);
    expect(productionRealAllowed([withoutField], DIGEST)).toBe(false);
    for (const value of ["true", 1, null, false])
      expect(productionRealAllowed([entry({ findingsReportExercised: value })], DIGEST)).toBe(
        false,
      );
  });

  it("refuses an entry with another digest, and a release digest that is not a SHA-256", () => {
    expect(productionRealAllowed([entry({ checkLogicDigest: OTHER })], DIGEST)).toBe(false);
    expect(productionRealAllowed([entry()], "not-a-digest")).toBe(false);
    expect(productionRealAllowed([entry()], undefined)).toBe(false);
  });

  it("allows a release when an entry has its digest and exercised findings-report", async () => {
    const text = JSON.stringify([entry({ checkLogicDigest: OTHER }), entry()]);
    const runs = await readApprovedRuns("f", async () => text);
    expect(runs).toHaveLength(2);
    expect(productionRealAllowed(runs, DIGEST)).toBe(true);
  });

  it("fails on a broken or wrongly shaped file, and on a read error other than a missing file", async () => {
    await expect(readApprovedRuns("f", async () => "{broken")).rejects.toThrow();
    await expect(readApprovedRuns("f", async () => '{"entries":[]}')).rejects.toThrow(/not a list/);
    await expect(
      readApprovedRuns("f", async () => {
        throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      }),
    ).rejects.toThrow(/EACCES/);
  });

  it("reads the real file location with the default reader (absent today)", async () => {
    expect(await readApprovedRuns("accuracy/does-not-exist/approved-runs.json")).toEqual([]);
  });
});
