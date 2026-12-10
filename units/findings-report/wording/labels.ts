import "@/units/findings-report/boundary";

/*
 * Labels shown in the report (entities.md TextCatalogue `labels`). Founder-owned wording, drafted
 * from the design and the PRD; the founder approves it through the pull request (NFR17.2).
 */

/** Finding class labels (AC4.9.5). */
export const CLASS_LABELS = {
  "likely-error": "Likely error",
  "worth-asking": "Worth asking",
  explained: "Explained",
} as const;

/** Confidence labels. */
export const CONFIDENCE_LABELS = { high: "High", medium: "Medium", low: "Low" } as const;

/** Route labels (BR6). */
export const ROUTE_LABELS = {
  "ask-the-hospital": "Ask the hospital",
  "explained-no-billing-concern": "Explained — no billing concern",
  "complex-professional-advice": "Complex — consider professional advice",
  "you-can-sort-this-out": "You can sort this out",
} as const;

/** Who a follow-up goes to. */
export const WHOM_LABELS = {
  "billing-desk": "The hospital billing desk",
  "patient-relations": "The patient relations or help desk",
  "medical-superintendent": "The medical superintendent or grievance officer",
  family: "You",
} as const;

/** Bill Breakdown row labels (AC4.11.4). */
export const BREAKDOWN_LABELS = {
  "likely-errors": "Likely errors",
  "worth-asking": "Worth asking",
  explained: "Explained",
  "not-assessed": "Could not be assessed",
} as const;

/** Plain labels of the reasons a check did not run (AC4.14.5). */
export const NOT_RUN_LABELS = {
  "needs-a-document": "Needs a document you can add",
  "still-being-tested": "Not yet available",
  "waiting-for-confirmation": "Waiting for you to confirm details",
  "needs-more-details": "Needs more details from the bill",
  "could-not-compare": "We could not find a price to compare with",
  "not-at-this-stage": "Not checked at this stage",
  "something-went-wrong": "Something went wrong",
} as const;

/** Letter titles (BR10.3), in offer order. */
export const LETTER_TITLES = {
  "itemised-bill-request": "Request for an itemised bill",
  "billing-query-list": "Questions about the bill",
  "implant-package-request": "Request for implant or package documents",
  "revised-bill-or-refund": "Request for a revised bill or refund",
  "grievance-escalation": "Request to review the bill",
} as const;

/**
 * The documents a finding or a check may need, by the key bill-analysis gives (BR6.5; the
 * `settlingDocument` and `missingInput` keys). A key not listed is named "A document from the
 * hospital".
 */
export const DOCUMENT_NAMES: Readonly<Record<string, string>> = {
  bill: "The hospital bill",
  "final-bill": "The final bill",
  "itemised-bill": "An itemised bill",
  "pharmacy-bill": "The pharmacy bill",
  "discharge-summary": "The discharge summary",
  "implant-invoice": "The implant invoice or sticker",
  "implant-invoice-or-sticker": "The implant invoice or sticker",
  "package-letter": "The package letter",
  "package-letter-or-estimate": "The package letter or estimate",
  "payment-receipt": "Your payment receipts",
  "missing-page": "The missing page of the bill",
  "correct-document": "The right document for this patient",
};

/** The reference lists a finding may cite, by source (entities.md RegulatoryReference). */
export const REFERENCE_NAMES = {
  "printed-mrp": "The MRP printed on the pack",
  "nppa-ceiling": "The NPPA ceiling price list",
  "nppa-device-cap": "The NPPA device price cap",
  "irdai-lists": "The IRDAI lists of items",
  "package-terms": "The package terms",
  receipt: "Your payment receipt",
  "bill-arithmetic": "The bill's own arithmetic",
  "hospital-document": "The hospital's own document",
} as const;

/**
 * The documents only the family holds (BR6.5). Defined with the routing traits, inside the
 * check-logic digest, because it moves a finding's route (code review R-02).
 */
export { FAMILY_DOCUMENTS } from "@/units/findings-report/build/routing/checkTraits";

/** Fixed short texts. */
export const TEXT = {
  foldedGroup: (n: number) => `Other things you may ask about (${n})`,
  deskHeading: "Billing Desk Summary",
  deskMore: (n: number) => `${n} more ${n === 1 ? "point is" : "points are"} in the full report`,
  deskChoose: "You can choose which points to raise",
  checklistEmpty: "You have not chosen any points to ask about yet.",
  withheldNote: "We found something here but could not show it",
  unreadLine: "This line could not be read",
  reconciledTotal: (amount: string) =>
    `Money that may be affected, each rupee counted once: ${amount}`,
  topThreeEmpty: "There is nothing we would ask about first.",
  location: (bill: string, date: string | undefined, page: number, line: number) =>
    `Bill ${bill}${date ? `, ${date}` : ""}, page ${page}, line ${line}`,
  documentLocation: (bill: string, date: string | undefined) =>
    `Bill ${bill}${date ? `, ${date}` : ""}`,
  noBillNumber: "without a number",
  hospitalPlaceholder: "[Hospital name]",
  referenceAsPrinted: "As printed on the bill",
  referenceArithmetic: "The bill's own arithmetic",
  referenceDocument: "The hospital's own document",
  referenceList: (list: string, version: string) => `${list}, version ${version}`,
  attach: (items: readonly string[]) => `Bring: ${items.join(", ")}`,
  documentName: (key: string) => DOCUMENT_NAMES[key] ?? "A document from the hospital",
  askForDocument: (name: string) => `Ask for this document, as it may settle the point: ${name}.`,
  addDocument: (name: string) => `Add this document so we can check again: ${name}.`,
  complexAsk:
    "Ask the treating doctor or patient relations to explain this charge. We cannot judge it from the bill.",
  performed: (plainName: string, checkId: string) => `${plainName} (${checkId})`,
  withheldCheck: (plainName: string) =>
    `${plainName}: we found something here but could not show it`,
  findingRef: (plainName: string, checkId: string) => `${plainName} (${checkId})`,
  noDocumentLocation: "The documents you gave",
  patientPlaceholder: "[Patient name]",
  familyNamePlaceholder: "[Your name]",
  familyContactPlaceholder: "[Your phone or email]",
  billNumbersPlaceholder: "[Bill numbers]",
  findingsHeading: "These are the points I would like to raise:",
} as const;
