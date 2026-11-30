import "server-only";
import { z } from "zod";
import { fraction } from "@/contracts/server/schemas/primitives";

/**
 * The numbers bill-analysis reads from the snapshot (entities.md AnalysisSettings; ADR-006).
 * Starting values are the agreed defaults (Functional Design Q3 to Q5); the optional ones have
 * no production value until rules-access sets one.
 */
export const AnalysisSettings = z.strictObject({
  lowConfidenceNumbers: fraction.default(0.85),
  lowConfidenceText: fraction.default(0.7),
  pageLegibilityMin: fraction.default(0.4),
  calculationTolerancePaise: z.int().min(0).max(1_000_000).default(100),
  priceTolerancePaise: z.int().min(0).max(1_000_000).default(0),
  nearDuplicatePageShare: fraction.default(0.9),
  dayConvention: z.enum(["calendar-days-inclusive"]).default("calendar-days-inclusive"),
  maxConsultantVisitsPerDay: z.int().min(1).max(100).optional(),
  repeatInvestigationWindowDays: z.int().min(1).max(365).optional(),
  gstOnCeilingPrices: z.record(z.string().min(1).max(64), z.number().min(0).max(1)).optional(),
});

/** The analysis settings. */
export type AnalysisSettings = z.output<typeof AnalysisSettings>;

/** The settings with every default applied (entities.md starting values). */
export const DEFAULT_ANALYSIS_SETTINGS: AnalysisSettings = Object.freeze(
  AnalysisSettings.parse({}),
);
