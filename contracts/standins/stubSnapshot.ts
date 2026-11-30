import "server-only";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { readVersioned } from "@/contracts/server/versioning/readVersioned";
import { deepFreeze } from "@/contracts/standins/operation";

/** The stub rule library version every skeleton output records (NFR5.1). */
export const STUB_RULE_LIBRARY_VERSION = "stand-in-0";

function loadStubSnapshot(): RuleSnapshot {
  // Read through the version-first reader, so the stub obeys the same rules as a real file.
  const read = readVersioned("rule-snapshot", {
    schemaVersion: 1,
    ruleLibraryVersion: STUB_RULE_LIBRARY_VERSION,
    referenceDataVersions: {
      "reference-prices": "stand-in-0",
      "grievance-timelines": "stand-in-0",
    },
    checks: [
      { checkId: "chk_duplicate-charges", state: "live", thresholds: {} },
      { checkId: "chk_arithmetic-totals", state: "live", thresholds: {} },
      { checkId: "chk_package-overcharge", state: "shadow", thresholds: {} },
    ],
    referenceItems: {},
    catalogue: {},
    labellingSettings: { complexCategories: [], medicalNecessityIsComplex: true },
  });
  if (!read.ok) throw new Error("stub rule snapshot does not match its schema");
  return read.value;
}

/**
 * The stub rule snapshot case-processing pins for every skeleton job. Deep-frozen, so the
 * same version always has the same content (BR8.2).
 */
export const STUB_RULE_SNAPSHOT: RuleSnapshot = deepFreeze(loadStubSnapshot());
