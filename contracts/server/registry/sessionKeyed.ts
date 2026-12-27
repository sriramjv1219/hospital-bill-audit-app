import "server-only";

/** The units that own data (unit-of-work.md); the owner names used by the registry. */
export type OwnerUnit =
  | "session-privacy"
  | "document-intake"
  | "bill-analysis"
  | "case-processing"
  | "findings-report"
  | "feedback-insights";

/** One entry of the session-keyed entity registry (entities.md, SessionKeyedEntity). */
export interface SessionKeyedEntity {
  readonly entity: string;
  readonly ownerUnit: OwnerUnit;
  /** Records reached through this entity and deleted with it. */
  readonly children: readonly string[];
}

/**
 * The single source of truth for which data is keyed by session and which unit deletes it
 * (BR5.1). `StoredCaseRecord` and `InsuranceInterestTotal` carry no session link and are
 * deliberately absent.
 */
export const SESSION_KEYED_ENTITIES: readonly SessionKeyedEntity[] = Object.freeze([
  { entity: "UploadedFile", ownerUnit: "document-intake", children: ["Page"] },
  // document-intake Group 4 (code-generation Step 51): a session's documents and its upload rate
  // count, deleted with its files; the checklist row is deleted last (security-design section 12).
  { entity: "UploadedDocument", ownerUnit: "document-intake", children: [] },
  { entity: "IntakeRateCount", ownerUnit: "document-intake", children: [] },
  { entity: "DocumentChecklist", ownerUnit: "document-intake", children: [] },
  { entity: "ExtractionResult", ownerUnit: "bill-analysis", children: [] },
  {
    entity: "Case",
    ownerUnit: "bill-analysis",
    // BillDocument, PaymentReceipt and ImplantEvidence added by change note CN-8.
    children: [
      "BillDocument",
      "BillLine",
      "BillTotals",
      "PaymentReceipt",
      "ClinicalSummary",
      "PackageTerms",
      "ImplantEvidence",
      "LineCorrection",
      "ConsistencyIssue",
    ],
  },
  { entity: "CheckRun", ownerUnit: "bill-analysis", children: ["CheckOutcome"] },
  { entity: "ProcessingJob", ownerUnit: "case-processing", children: [] },
  // case-processing (NFR Design change note; security-design section 6, NFR8.2): the session's
  // processing record and its route rate counts, deleted with its jobs.
  { entity: "SessionProcessing", ownerUnit: "case-processing", children: [] },
  { entity: "ProcessingRateCount", ownerUnit: "case-processing", children: [] },
  // findings-report's six entities (change note CN-19; findings-report BR14.3).
  { entity: "Finding", ownerUnit: "findings-report", children: ["FindingMark"] },
  {
    entity: "ReportRevision",
    ownerUnit: "findings-report",
    children: ["ReportBillDetails", "WithheldFinding"],
  },
  { entity: "FirstLookSummary", ownerUnit: "findings-report", children: [] },
  { entity: "FindingRating", ownerUnit: "feedback-insights", children: [] },
  { entity: "PlanAnswer", ownerUnit: "feedback-insights", children: [] },
  { entity: "InterestClickFlag", ownerUnit: "feedback-insights", children: [] },
  // The consented record's write token and the feedback rate counter (change note CN-25).
  { entity: "RecordWriteToken", ownerUnit: "feedback-insights", children: [] },
  { entity: "FeedbackRateCount", ownerUnit: "feedback-insights", children: [] },
  // session-privacy's per-session rate count (NFR Design change note; security-design section 1,
  // R-05): a child of the session row by a cascading foreign key, so it cannot outlive the session.
  { entity: "SessionRateCount", ownerUnit: "session-privacy", children: [] },
  // Deleted last, by session-privacy itself (functional-spec.md section 3, step 7).
  {
    entity: "Session",
    ownerUnit: "session-privacy",
    children: ["ConsentRecord", "PatientDeclaration"],
  },
]);

/** The registry entity names owned by `owner`, in registry order. */
export function entitiesOwnedBy(owner: OwnerUnit): string[] {
  return SESSION_KEYED_ENTITIES.filter((e) => e.ownerUnit === owner).map((e) => e.entity);
}

/** The units session-privacy asks to delete a session: derived, never kept by hand (BR5.2). */
export type DeletionOwner = Exclude<OwnerUnit, "session-privacy">;

/**
 * session-privacy's deletion list: the distinct owner units in the registry other than
 * session-privacy, in registry order (BR5.2).
 */
export function deletionList(): DeletionOwner[] {
  const owners: DeletionOwner[] = [];
  for (const { ownerUnit } of SESSION_KEYED_ENTITIES) {
    if (ownerUnit !== "session-privacy" && !owners.includes(ownerUnit)) owners.push(ownerUnit);
  }
  return owners;
}
