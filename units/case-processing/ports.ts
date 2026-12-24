// What case-processing needs from the other units (TS-3; unit-of-work.md U5; functional-spec.md
// sections 2 to 4). Every part is a contracts interface, or a narrow pick of one, injected by the
// container (the in-app profiles) or the worker entry point (Group 3); this unit never imports
// another unit. The pick keeps each dependency to the calls the steps actually make, so a test stub
// needs nothing else.
import "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { BillReaderAdapter } from "@/contracts/types/interfaces/c6";
import type {
  BillAnalysis,
  DocumentIntake,
  FindingsReport,
  PinnedSnapshot,
  SnapshotAtInput,
} from "@/contracts/types/interfaces/units";
import type { BillStage, RuleSnapshot } from "@/contracts/types/shapes";

/** document-intake (C8): the pages, their images and results, the bill-model inputs, release. */
export type IntakePort = Pick<
  DocumentIntake,
  | "pagesToProcess"
  | "pageImage"
  | "recordReadResults"
  | "releaseOriginal"
  | "billModelInputs"
  | "recordBillModelResults"
>;

/** bill-analysis (C10): reading a page, the bill model, the checks and the report's bill details. */
export type AnalysisPort = Pick<
  BillAnalysis,
  "readPage" | "buildBillModel" | "runChecks" | "reportDetails"
>;

/** findings-report (C11): the findings and the report of a check run. */
export type FindingsPort = Pick<FindingsReport, "buildFindings" | "buildReport">;

/** rules-access (C13): the pin of the latest approved version, and a version by its label (BR4.1, BR4.2). */
export interface RulesPort {
  pinSnapshot(): Promise<Result<PinnedSnapshot>>;
  snapshotAt(input: SnapshotAtInput): Promise<Result<RuleSnapshot>>;
}

/** The other units a running job calls (W3 to W6). */
export interface ProcessingUnits {
  readonly intake: IntakePort;
  readonly analysis: AnalysisPort;
  readonly findings: FindingsPort;
  readonly rules: RulesPort;
  /** The configured bill-reader adapter passed to every `readPage` (CN-7; C3). */
  readonly adapter: BillReaderAdapter;
  /**
   * The bill stage when document-intake holds none (the skeleton never asks "When are you
   * checking?"); document-intake's own answer always wins (bill-analysis section 16).
   */
  readonly billStageFor?: (sessionId: SessionId) => BillStage | undefined;
}
