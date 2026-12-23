/**
 * @jest-environment jsdom
 */
import { readFileSync } from "node:fs";
import path from "node:path";

// Change note CN-IU6 (internal-ui security-design section 16): the library value schemas and their
// dependency closure moved to `contracts/shared/library/`, browser-safe. Every old file re-exports
// the moved names, so rules-access and every other importer behave exactly as before.

const SHARED_FILES = [
  "contracts/shared/library/vocabulary.ts",
  "contracts/shared/library/ids.ts",
  "contracts/shared/library/dates.ts",
  "contracts/shared/library/analysisSettings.ts",
  "contracts/shared/library/values.ts",
] as const;

const STAFF_ID = "stf_AAAAAAAAAAAAAAAAAAAAAA";

describe("contracts/shared/library is browser-safe", () => {
  it.each(SHARED_FILES)("%s has no server-only import and no server or unit import", (file) => {
    const source = readFileSync(path.join(process.cwd(), file), "utf8");
    expect(source).not.toMatch(/["']server-only["']/);
    expect(source).not.toMatch(/@\/contracts\/server\//);
    expect(source).not.toMatch(/@\/units\//);
    expect(source).not.toMatch(/@\/app\//);
  });

  it("every file loads in jsdom with no server-only stub", () => {
    jest.isolateModules(() => {
      // Any reach into a server-only module would throw here, not be silently stubbed.
      jest.doMock("server-only", () => {
        throw new Error("a shared file reached a server-only module");
      });
      for (const file of SHARED_FILES) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        expect(() => require(path.join(process.cwd(), file))).not.toThrow();
      }
    });
    expect(typeof window).toBe("object");
  });
});

describe("the old files re-export the same objects", () => {
  // Loaded after the isolation test, with the normal test mapping for `server-only`.
  /* eslint-disable @typescript-eslint/no-require-imports */
  const sharedVocabulary = require("@/contracts/shared/library/vocabulary");
  const serverVocabulary = require("@/contracts/server/vocabulary/vocabulary");
  const sharedIds = require("@/contracts/shared/library/ids");
  const serverKinds = require("@/contracts/server/ids/kinds");
  const primitives = require("@/contracts/server/schemas/primitives");
  const sharedDates = require("@/contracts/shared/library/dates");
  const sharedSettings = require("@/contracts/shared/library/analysisSettings");
  const serverDeclarations = require("@/contracts/server/declarations/checkDeclarations");
  const sharedValues = require("@/contracts/shared/library/values");
  const rulesValues = require("@/units/rules-access/model/values");
  const rulesLibrary = require("@/units/rules-access/model/library");
  const rulesCommon = require("@/units/rules-access/model/common");
  /* eslint-enable @typescript-eslint/no-require-imports */

  it.each([
    "CATEGORIES",
    "Category",
    "DEVICE_KINDS",
    "FEE_TYPES",
    "CATALOGUE_KINDS",
    "REFERENCE_LISTS",
    "GRIEVANCE_STEP_KEYS",
    "GrievanceStepKey",
  ])("vocabulary %s", (name) => {
    expect(sharedVocabulary[name]).toBeDefined();
    expect(serverVocabulary[name]).toBe(sharedVocabulary[name]);
  });

  it.each([
    "ID_KINDS",
    "ID_KIND_NAMES",
    "RANDOM_ID_LENGTH",
    "RANDOM_PART_PATTERN",
    "NAMED_PART_PATTERN",
    "NAMED_PART_MAX",
    "idPattern",
  ])("ids %s", (name) => {
    expect(sharedIds[name]).toBeDefined();
    expect(serverKinds[name]).toBe(sharedIds[name]);
  });

  it("calendarDate", () => {
    expect(primitives.calendarDate).toBe(sharedDates.calendarDate);
    expect(rulesValues.calendarDate).toBe(sharedDates.calendarDate);
    expect(rulesCommon.Day).toBe(sharedDates.calendarDate);
  });

  it.each(["SETTING_TYPES", "AnalysisSettingDeclaration", "ANALYSIS_SETTING_DECLARATIONS"])(
    "analysis settings %s",
    (name) => {
      expect(sharedSettings[name]).toBeDefined();
      expect(serverDeclarations[name]).toBe(sharedSettings[name]);
    },
  );

  it.each([
    "REFERENCE_VALUES",
    "ReferenceKey",
    "CatalogueEntryKey",
    "LISTS_WITH_UNIT",
    "referenceValueSchema",
    "analysisSettingSchema",
    "ReferenceItemValue",
    "CatalogueValue",
    "LabellingValue",
    "PROVENANCE_FIELDS",
  ])("values %s", (name) => {
    expect(sharedValues[name]).toBeDefined();
    expect(rulesValues[name]).toBe(sharedValues[name]);
  });

  it("Provenance and splitReferenceKey", () => {
    expect(rulesLibrary.Provenance).toBe(sharedValues.Provenance);
    expect(rulesCommon.splitReferenceKey).toBe(sharedValues.splitReferenceKey);
  });

  it("the server ID schemas are built on the shared table", () => {
    expect(primitives.ids.StaffId.safeParse(STAFF_ID).success).toBe(true);
    for (const kind of sharedIds.ID_KIND_NAMES) {
      const prefix = sharedIds.ID_KINDS[kind].prefix;
      const sample =
        sharedIds.ID_KINDS[kind].formation === "named"
          ? `${prefix}cal-01`
          : `${prefix}${"A".repeat(sharedIds.RANDOM_ID_LENGTH)}`;
      expect(primitives.ids[kind].safeParse(sample).success).toBe(true);
    }
  });

  it.each([
    [STAFF_ID, true],
    ["stf_abcdefghijklmnopqrstu_", true],
    ["stf_AAAAAAAAAAAAAAAAAAAAA", false], // 21 characters
    ["stf_AAAAAAAAAAAAAAAAAAAAAAA", false], // 23 characters
    ["tbl_AAAAAAAAAAAAAAAAAAAAAA", false], // another kind's prefix
    ["stf_AAAAAAAAAAAAAAAAAAAA+/", false], // not URL-safe
    ["", false],
    [42, false],
  ])("shared StaffId and ids.StaffId agree on %p", (value, expected) => {
    expect(sharedIds.StaffId.safeParse(value).success).toBe(expected);
    expect(primitives.ids.StaffId.safeParse(value).success).toBe(expected);
  });

  it("the shared provenance owner is the shared StaffId", () => {
    const base = { source: "https://example.org/notice", effectiveFrom: "2026-01-01" };
    const ok = sharedValues.Provenance.safeParse({
      ...base,
      owner: STAFF_ID,
      reviewDate: "2026-06-01",
    });
    expect(ok.success).toBe(true);
    const badOwner = sharedValues.Provenance.safeParse({
      ...base,
      owner: "stf_short",
      reviewDate: "2026-06-01",
    });
    expect(badOwner.success).toBe(false);
    const reviewBefore = sharedValues.Provenance.safeParse({
      ...base,
      owner: STAFF_ID,
      reviewDate: "2025-12-31",
    });
    expect(reviewBefore.success).toBe(false);
  });

  it("referenceValueSchema types each list and each analysis setting", () => {
    const ceiling = sharedValues.referenceValueSchema("nppa-ceiling", "x");
    expect(ceiling.safeParse({ ceilingPaisePerUnit: 1200 }).success).toBe(true);
    expect(ceiling.safeParse({ ceilingPaisePerUnit: 1.5 }).success).toBe(false);
    const day = sharedValues.referenceValueSchema("analysis-setting", "dayConvention");
    expect(day.safeParse({ value: "calendar-days-inclusive" }).success).toBe(true);
    expect(day.safeParse({ value: "nights" }).success).toBe(false);
    const visits = sharedValues.analysisSettingSchema("maxConsultantVisitsPerDay");
    expect(visits.safeParse({ value: 3 }).success).toBe(true);
    expect(visits.safeParse({ value: 0 }).success).toBe(false);
    expect(sharedValues.referenceValueSchema("analysis-setting", "unknown")).toBeUndefined();
    expect(sharedValues.referenceValueSchema("no-such-list", "x")).toBeUndefined();
  });

  it("splitReferenceKey splits list and key", () => {
    expect(sharedValues.splitReferenceKey("gst-rate/9018")).toEqual({
      list: "gst-rate",
      key: "9018",
    });
    expect(sharedValues.splitReferenceKey("gst-rate/")).toBeUndefined();
    expect(sharedValues.splitReferenceKey("/x")).toBeUndefined();
  });
});
