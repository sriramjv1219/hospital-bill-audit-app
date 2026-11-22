// Step 6: versioned shapes and the accuracy file (BR4.1 to BR4.3, NFR7.2, NFR16.1).
import {
  KNOWN_VERSIONS,
  checkSchemaVersion,
  readVersioned,
} from "@/contracts/server/versioning/readVersioned";
import { clone, validAccuracyFile, validRuleSnapshot } from "../harness/builders";

function code(result: { ok: boolean; error?: { code: string } }) {
  return result.ok ? "OK" : result.error?.code;
}

describe("accuracy result file (C5)", () => {
  it("reads a valid file", () => {
    expect(code(readVersioned("accuracy-run-result", validAccuracyFile()))).toBe("OK");
  });

  it("refuses an unknown schemaVersion before any other check", () => {
    const file = { ...validAccuracyFile(), schemaVersion: 2, extra: "x", serviceApproved: "no" };
    expect(code(readVersioned("accuracy-run-result", file))).toBe("SCHEMA_VERSION_UNKNOWN");
  });

  it("refuses a missing or non-number schemaVersion and a non-object file", () => {
    const file = validAccuracyFile();
    delete file.schemaVersion;
    expect(code(readVersioned("accuracy-run-result", file))).toBe("SCHEMA_VERSION_UNKNOWN");
    expect(code(readVersioned("accuracy-run-result", { ...file, schemaVersion: "1" }))).toBe(
      "SCHEMA_VERSION_UNKNOWN",
    );
    expect(code(readVersioned("accuracy-run-result", [1]))).toBe("SCHEMA_VERSION_UNKNOWN");
    expect(code(readVersioned("accuracy-run-result", null))).toBe("SCHEMA_VERSION_UNKNOWN");
  });

  it("refuses an unlisted field at top level with UNLISTED_FIELD", () => {
    const file = { ...validAccuracyFile(), patientName: "Synthetic Person" };
    expect(code(readVersioned("accuracy-run-result", file))).toBe("UNLISTED_FIELD");
  });

  it("refuses an unlisted field nested inside a list with UNLISTED_FIELD", () => {
    const file = clone(validAccuracyFile()) as { perBill: Record<string, unknown>[] };
    file.perBill[0].lineText = "Synthetic line";
    expect(code(readVersioned("accuracy-run-result", file))).toBe("UNLISTED_FIELD");
  });

  it("refuses an unlisted field nested in coverage with UNLISTED_FIELD", () => {
    const file = clone(validAccuracyFile()) as { coverage: Record<string, unknown> };
    file.coverage.byPatient = { x: 1 };
    expect(code(readVersioned("accuracy-run-result", file))).toBe("UNLISTED_FIELD");
  });

  it("refuses a missing serviceApproved (NFR16.1)", () => {
    const file = validAccuracyFile();
    delete file.serviceApproved;
    expect(code(readVersioned("accuracy-run-result", file))).toBe("VALIDATION_FAILED");
  });

  it("refuses an out-of-range score and a non-UTC run time", () => {
    expect(
      code(readVersioned("accuracy-run-result", { ...validAccuracyFile(), lineAccuracyPdf: 1.2 })),
    ).toBe("VALIDATION_FAILED");
    expect(
      code(
        readVersioned("accuracy-run-result", {
          ...validAccuracyFile(),
          ranAt: "2026-11-15T15:30:00+05:30",
        }),
      ),
    ).toBe("VALIDATION_FAILED");
  });
});

describe("rule snapshot", () => {
  it("reads a valid snapshot and refuses an unknown version", () => {
    expect(code(readVersioned("rule-snapshot", validRuleSnapshot()))).toBe("OK");
    expect(code(readVersioned("rule-snapshot", { ...validRuleSnapshot(), schemaVersion: 9 }))).toBe(
      "SCHEMA_VERSION_UNKNOWN",
    );
  });

  it("refuses an unknown field with VALIDATION_FAILED (strict file shape)", () => {
    expect(code(readVersioned("rule-snapshot", { ...validRuleSnapshot(), extra: 1 }))).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("refuses a negative complexValueThreshold (money policy)", () => {
    const snap = clone(validRuleSnapshot()) as { labellingSettings: Record<string, unknown> };
    snap.labellingSettings.complexValueThreshold = -100;
    expect(code(readVersioned("rule-snapshot", snap))).toBe("VALIDATION_FAILED");
  });
});

describe("known versions", () => {
  it("lists version 1 for the three versioned shapes", () => {
    expect(KNOWN_VERSIONS).toEqual({
      "consented-record": [1],
      "rule-snapshot": [1],
      "accuracy-run-result": [1],
    });
    expect(code(checkSchemaVersion("consented-record", { schemaVersion: 1 }))).toBe("OK");
    expect(code(checkSchemaVersion("consented-record", { schemaVersion: 0 }))).toBe(
      "SCHEMA_VERSION_UNKNOWN",
    );
  });
});
