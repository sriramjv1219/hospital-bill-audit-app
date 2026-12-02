import "server-only";
import { AnalysisSettings } from "@/contracts/server/schemas/snapshotContent";

// The analysis settings shape moved to the contracts unit with no change of meaning (change note
// CN-13), so rules-access can validate and publish it; this unit reads it from there.
export { AnalysisSettings };

/** The settings with every default applied (entities.md starting values). */
export const DEFAULT_ANALYSIS_SETTINGS: AnalysisSettings = Object.freeze(
  AnalysisSettings.parse({}),
);
