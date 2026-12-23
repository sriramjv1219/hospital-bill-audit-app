/**
 * @jest-environment node
 */
// The release gate's header-check step (internal-ui code-generation Step 51; D1 R-10): passed
// passes; not-run, failed, a missing file and a broken file all fail. Made-up result files only.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gateOf, readResult } from "@/scripts/internal-ui/release-gate-header";

const fileWith = (staging: string, production = "not-run") =>
  JSON.stringify({
    schemaVersion: 1,
    checkedAt: "2026-12-23T00:00:00.000Z",
    environments: {
      staging: { result: staging, attempts: 1, reasons: [] },
      production: { result: production, attempts: 0, reasons: [] },
    },
  });

describe("gateOf", () => {
  it("passes only when staging passed", () => {
    expect(gateOf(fileWith("passed"))).toEqual({
      pass: true,
      reason: "staging: header check passed",
    });
  });

  it("fails when staging was not run", () => {
    expect(gateOf(fileWith("not-run", "passed"))).toEqual({
      pass: false,
      reason: "staging: header check not run",
    });
  });

  it("fails when staging failed", () => {
    expect(gateOf(fileWith("failed")).pass).toBe(false);
    expect(gateOf(fileWith("failed")).reason).toBe("staging: header check failed");
  });

  it("fails with no file, a broken file or no staging line", () => {
    expect(gateOf(undefined)).toEqual({ pass: false, reason: "no header-check result was found" });
    expect(gateOf("{not json").reason).toBe("the header-check result is not valid JSON");
    expect(gateOf("null").reason).toBe("staging: no header-check result");
    expect(gateOf(JSON.stringify({ environments: {} })).pass).toBe(false);
    expect(gateOf(fileWith("passed?")).pass).toBe(false);
  });

  it("can gate another environment by name", () => {
    expect(gateOf(fileWith("failed", "passed"), "production").pass).toBe(true);
  });
});

describe("readResult", () => {
  it("reads a file and answers undefined for a missing one", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "iu-gate-"));
    try {
      const file = path.join(dir, "header-check.json");
      writeFileSync(file, fileWith("passed"));
      expect(gateOf(readResult(file)).pass).toBe(true);
      expect(readResult(path.join(dir, "missing.json"))).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
