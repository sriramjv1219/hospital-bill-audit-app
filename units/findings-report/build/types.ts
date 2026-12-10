import "@/units/findings-report/boundary";
import type { CheckId, FileId, LineId } from "@/contracts/types/ids";
import type { CheckResult, ReportBillDetailsInput } from "@/contracts/types/shapes";
import type { REFERENCE_SOURCES } from "@/units/findings-report/model/stored";
import type { Confidence, FindingClass } from "@/units/findings-report/model/stored";

/* The in-memory types the FindingBuilder passes between its steps (W1 steps 3 to 7). */

/** A reference source a finding cites. */
export type ReferenceSource = (typeof REFERENCE_SOURCES)[number];

/** One line as the bill details give it. */
export type LineDigest = ReportBillDetailsInput["lines"][number];
/** One bill document as the bill details give it. */
export type BillDocumentRef = ReportBillDetailsInput["billDocuments"][number];

/** One candidate finding: one check result before any merge (BR2.1). */
export interface Candidate {
  readonly checkId: CheckId;
  readonly resultKey: string;
  /** The group key (BR2.2); results that may not merge use their result key. */
  readonly groupKey: string;
  readonly kind: CheckResult["kind"];
  readonly findingClass: FindingClass;
  readonly confidence: Confidence;
  readonly whoToAsk: CheckResult["whoToAsk"];
  /** The lines it names, each once, in bill and reading order. */
  readonly lineIds: readonly LineId[];
  /** Each line's share, in paise, capped at the line's net (BR3.1). */
  readonly shares: ReadonlyMap<LineId, number>;
  /** The money no line carries (BR3.1; R-11). */
  readonly unallocated: number;
  /** Whether bill-analysis gave line shares (BR1.3). */
  readonly hasLineShares: boolean;
  readonly documentRefs: readonly FileId[];
  readonly reference?: CheckResult["reference"];
  readonly facts: Readonly<Record<string, string>>;
  readonly settlingDocument?: string;
  readonly billed?: number;
  readonly expected?: number;
  readonly difference?: number;
}

/** A finding after grouping (BR2.3), before it is worded. */
export interface GroupedFinding extends Candidate {
  readonly resultKeys: readonly string[];
  /** The union of the merged results' references (BR2.3). */
  readonly references: readonly NonNullable<CheckResult["reference"]>[];
  readonly affectedAmount: number;
}
