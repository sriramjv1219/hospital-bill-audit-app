// Synthetic consented extracts for the RecordBuilder tests (plan Steps 17 and 19). Every value is
// made up: the names, phone numbers, UHIDs and PIN codes are canaries, not real people or bills.
import type { CheckId, FindingId, LineId, SessionId } from "@/contracts/types/ids";
import type { CaseView, ConsentedFinding, LineView } from "@/contracts/types/shapes";
import { newId } from "@/contracts/server/ids/newId";
import type { CaseExtract, RecordBuildInput } from "@/units/feedback-insights/record/recordBuilder";
import type { FindingRating } from "@/units/feedback-insights/model/sessionRows";

/** Canaries that must never reach a stored record (BR5.2, BR5.5, BR5.6). */
export const CANARIES = [
  "Ramesh Kumar",
  "9876543210",
  "UHID-778812",
  "500034",
  "ramesh.kumar@example.com",
  "POL/4471/99812",
  "Inj. Ceftriaxone 1g",
] as const;

/** A confident read value, as bill-analysis shows it. */
export function read(value: string, confidence = 0.97) {
  return { value, confidence, confirmed: true };
}

/** One synthetic line as read. */
export function lineView(over: Partial<LineView> & { lineId?: LineId } = {}): LineView {
  return {
    lineId: over.lineId ?? newId("LineId"),
    sourcePage: 1,
    originalDescription: "Dr visit - Ramesh Kumar 9876543210",
    matchStatus: "unmatched",
    category: "Professional Fees",
    netAmount: read("1500.00"),
    confirmed: true,
    ...over,
  };
}

/** One synthetic consented finding. */
export function consentedFinding(over: Partial<ConsentedFinding> = {}): ConsentedFinding {
  return {
    findingId: newId("FindingId"),
    checkIds: ["chk_dup-01" as CheckId],
    category: "Professional Fees",
    findingClass: "likely-error",
    confidence: "high",
    affectedAmount: 150_000,
    route: "ask-the-hospital",
    lineIds: [],
    ...over,
  };
}

/** The S5 input of functional-spec section 9, with its IDs, for checks that they are not kept. */
export function s5Input() {
  const sessionId = newId("SessionId") as SessionId;
  const lines = [
    lineView({ serviceDate: read("2026-03-04") }),
    lineView({
      originalDescription: "Inj. Ceftriaxone 1g",
      standardDescription: "Ceftriaxone 1 g injection",
      matchStatus: "name",
      category: "Pharmacy (drugs)",
      serviceDate: read("2026-03-02"),
      quantity: read("2"),
      unitRate: read("120.50"),
      netAmount: read("241.00"),
    }),
    lineView({
      originalDescription: "Misc charges UHID-778812",
      category: "Medical Consumables",
      netAmount: read("80.00"),
    }),
  ];
  const caseView: CaseView = {
    hospitalName: read("Sunrise Hospital, Banjara Hills, 500034"),
    hospitalCity: read("Hyderabad"),
    admissionDate: read("2026-03-03"),
    admissionTime: read("10:30"),
    dischargeDate: read("2026-03-06"),
    dischargeTime: read("18:00"),
    treatmentType: read("Medical"),
    paymentMode: read("Cash"),
    insurerOrTpa: read("Synthetic Insurer Ltd"),
    billStage: "at-discharge",
    billStageMismatch: false,
    detailsConfirmed: true,
    patientAgeBand: "40-49",
    patientGender: "male",
  };
  const caseExtract: CaseExtract = {
    case: caseView,
    lines,
    clinicalSummary: {
      procedures: [],
      diagnoses: ["Dengue fever"],
      proceduresNotOnList: 0,
      diagnosesNotOnList: 0,
    },
  };
  const findingA = consentedFinding({ lineIds: [lines[0].lineId], mark: "will-ask" });
  const ratings: FindingRating[] = [
    {
      sessionId,
      findingId: findingA.findingId as FindingId,
      rating: "wrong",
      fixedReason: "amount-wrong",
    },
  ];
  const input: RecordBuildInput = {
    caseExtract,
    findings: [findingA],
    ratings,
    planAnswer: "talk-to-billing-desk",
    recordId: "AAAAAAAAAAAAAAAAAAAAAA",
    nowMs: Date.UTC(2026, 2, 6, 14, 59, 59),
  };
  return { sessionId, input };
}
