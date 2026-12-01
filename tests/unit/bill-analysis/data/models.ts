// A minimal, well-formed bill model for the storage tests. Synthetic values only.
import type { SessionId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import type { BillModel } from "@/units/bill-analysis/model/billModel";
import { DEFAULT_ANALYSIS_SETTINGS } from "@/units/bill-analysis/model/settings";

export function minimalModel(sessionId: SessionId, lines = 1): BillModel {
  const caseId = newId("CaseId");
  const billDocumentId = newId("BillDocumentId");
  const fileId = newId("FileId");
  return {
    schemaVersion: 1,
    kind: "bill-model",
    case: {
      caseId,
      sessionId,
      detailsConfirmed: false,
      billStageMismatch: false,
      unassessedAmount: 0,
      ruleLibraryVersion: "fixture-1",
      referenceDataVersions: {},
      builtAt: "2026-11-30T10:00:00Z",
    },
    billDocuments: [
      {
        billDocumentId,
        caseId,
        documentKey: "final-bill|SYN-1",
        documentType: "final-bill",
        fileIds: [fileId],
        role: "primary-hospital",
        isSummaryBill: false,
        checked: true,
        inCaseTotal: true,
        unassessedAmount: 0,
        totalBasis: "none",
        totals: { sectionSubtotals: [], pageCarryForwards: [] },
      },
    ],
    lines: Array.from({ length: lines }, (_, i) => ({
      lineId: newId("LineId"),
      caseId,
      billDocumentId,
      lineKey: `SYN-1|p1|${i}`,
      order: i,
      sourceFileId: fileId,
      sourcePage: 1,
      sourcePosition: { page: 1, box: { x: 0.1, y: 0.1, w: 0.5, h: 0.02 } },
      lineKind: "charge" as const,
      originalDescription: `Synthetic line ${i}`,
      descriptionConfidence: 0.95,
      descriptionConfirmed: false,
      matchStatus: "unmatched" as const,
      category: "Other" as const,
      netAmount: { value: 100, printed: "1.00", confidence: 0.95, confirmed: false },
      confidence: 0.95,
      toConfirm: false,
      confirmed: false,
      correctedByUser: false,
    })),
    unreadLines: [],
    paymentReceipts: [],
    implantEvidence: [],
    consistencyIssues: [],
    lineCorrections: [],
    settings: DEFAULT_ANALYSIS_SETTINGS,
  };
}
