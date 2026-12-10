import "@/units/findings-report/boundary";
import type { CheckProfile } from "@/units/findings-report/model/catalogue";
import { defineProfile } from "@/units/findings-report/wording/profiles/define";

/*
 * One profile per check ID (BR1.3; entities.md CheckProfile): the 33 checks of bill-analysis.
 * Founder-owned wording, drafted from the design and the PRD; the founder approves it through the
 * pull request (NFR17.2). A check without a profile has its findings withheld (BR1.3).
 */

const SUM = "A short question at the billing desk.";
const DOC = "You may need to ask for a document.";
const TALK = "This may need a talk with the hospital.";

export const CHECK_PROFILES: readonly CheckProfile[] = [
  // ---------- calculation ----------
  defineProfile("CAL-01", {
    plainName: "A line's amount does not add up",
    explanation:
      "We multiply the quantity by the rate on each line. We then compare it with the amount the bill shows.",
    saw: "The amount appears different from the quantity times the rate.",
    concern: "You may be charged more than the line's own numbers give.",
    ask: "Please check the sum on this line and correct it if needed.",
    desk: "please correct the line amount",
    effortNote: SUM,
  }),
  defineProfile("CAL-02", {
    plainName: "A section subtotal does not add up",
    explanation:
      "We add the lines in each section. We then compare the sum with the subtotal the bill prints.",
    saw: "The printed subtotal appears different from the lines under it.",
    concern: "The bill total may be higher than its lines.",
    ask: "Please check this subtotal against its lines and correct it if needed.",
    desk: "please correct the section subtotal",
    effortNote: SUM,
  }),
  defineProfile("CAL-03", {
    plainName: "The bill total does not add up",
    explanation:
      "We add the sections or lines of the bill. We then compare the sum with the total the bill prints.",
    saw: "The printed total appears different from what its parts add up to.",
    concern: "You may be asked to pay more than the bill's own lines come to.",
    ask: "Please check the bill total against its lines and correct it if needed.",
    desk: "please correct the bill total",
    effortNote: SUM,
  }),
  defineProfile("CAL-04", {
    plainName: "A discount was not applied as stated",
    explanation:
      "We work out the discount from the rate the bill states. We then compare it with the discount shown.",
    saw: "The discount appears smaller than the stated rate gives.",
    concern: "You may not have received the full discount.",
    ask: "Please apply the stated discount and send a revised bill.",
    desk: "please apply the stated discount",
    effortNote: SUM,
    letterKinds: ["billing-query-list", "revised-bill-or-refund"],
  }),
  defineProfile("CAL-06", {
    plainName: "A payment may be missing from the bill",
    explanation: "We compare your receipts with the advances and payments the bill shows.",
    saw: "A receipt appears not to be counted on the bill.",
    concern: "Money you paid may not be taken off what you owe.",
    ask: "Please add this receipt to the payments on the bill.",
    desk: "please add the missing payment",
    effortNote: SUM,
    attach: ["The bill", "Your payment receipts"],
    letterKinds: ["billing-query-list", "revised-bill-or-refund"],
  }),
  defineProfile("CAL-07", {
    plainName: "The balance due does not add up",
    explanation:
      "We take the total, then subtract discounts, advances and payments. We then compare the result with the balance due.",
    saw: "The balance due appears different from the bill's own figures.",
    concern: "You may be asked to pay more than the balance should be.",
    ask: "Please check the balance due and correct it if needed.",
    desk: "please correct the balance due",
    effortNote: SUM,
    letterKinds: ["billing-query-list", "revised-bill-or-refund"],
  }),
  // ---------- duplicates ----------
  defineProfile("DUP-01", {
    plainName: "The same charge appears more than once",
    explanation:
      "We look for lines with the same item, date, quantity and rate. Two such lines may be one charge billed twice.",
    saw: "This charge appears more than once on the same day.",
    concern: "You may be charged twice for one item.",
    ask: "Please check whether this charge was billed more than once and remove any repeat.",
    desk: "please remove the repeated charge",
    effortNote: SUM,
    letterKinds: ["billing-query-list", "revised-bill-or-refund"],
  }),
  defineProfile("DUP-03", {
    plainName: "A test may have been repeated",
    explanation:
      "We look for the same test on two days close together. The discharge summary may not mention why.",
    saw: "This test appears on more than one day.",
    concern: "A repeat test may not have been needed. It is worth asking why it was done again.",
    ask: "Please explain why this test was done again.",
    desk: "please explain the repeated test",
    effortNote: TALK,
  }),
  defineProfile("DUP-04", {
    plainName: "More doctor visits than usual on one day",
    explanation:
      "We count the visits by the same doctor on the same day. We compare that with the usual number.",
    saw: "More visits appear on this day than usual.",
    concern: "Some visits may be billed more than once.",
    ask: "Please explain the number of visits billed on this day.",
    desk: "please explain the visits billed",
    effortNote: TALK,
  }),
  defineProfile("DUP-05", {
    plainName: "Items may be billed on top of a package",
    explanation:
      "We look for items billed on their own when a package line may already cover them.",
    saw: "These items appear to be billed beside a package that may cover them.",
    concern: "You may be paying twice for items in the package.",
    ask: "Please explain whether the package already covers these items.",
    desk: "please explain the items billed beside the package",
    effortNote: DOC,
    letterKinds: ["billing-query-list", "implant-package-request"],
  }),
  defineProfile("DUP-06", {
    plainName: "An item may be on two bills",
    explanation:
      "We compare the hospital bill with a separate pharmacy bill. The same item may appear on both.",
    saw: "This item appears on both the hospital bill and a separate bill.",
    concern: "You may be paying twice for the same item.",
    ask: "Please check whether this item was billed on both bills and remove the repeat.",
    desk: "please remove the item billed on both bills",
    effortNote: SUM,
    attach: ["The hospital bill", "The pharmacy bill"],
    letterKinds: ["billing-query-list", "revised-bill-or-refund"],
  }),
  defineProfile("DUP-07", {
    plainName: "An interim bill may be counted twice",
    explanation:
      "We check that the final bill counts each interim bill once. An interim bill is one given during the stay.",
    saw: "An interim bill's amount appears to be counted twice in the final bill.",
    concern: "You may be charged twice for the same days.",
    ask: "Please check that each interim bill is counted once in the final bill.",
    desk: "please count the interim bill once",
    effortNote: SUM,
    attach: ["The final bill", "The interim bills"],
    letterKinds: ["billing-query-list", "revised-bill-or-refund"],
  }),
  // ---------- stay ----------
  defineProfile("LOS-01", {
    plainName: "More room days billed than days in hospital",
    explanation:
      "We count the days from admission to discharge. We then compare them with the room days billed.",
    saw: "More room days appear to be billed than the days of the stay.",
    concern: "You may be charged for days not spent in hospital.",
    ask: "Please check the number of room days billed against the stay dates.",
    desk: "please correct the room days billed",
    effortNote: SUM,
    letterKinds: ["billing-query-list", "revised-bill-or-refund"],
  }),
  defineProfile("LOS-03", {
    plainName: "A charge dated outside the stay",
    explanation: "We check that each charge is dated within the stay, from admission to discharge.",
    saw: "This charge appears to be dated before admission or after discharge.",
    concern: "This charge may not belong to this stay.",
    ask: "Please explain this charge dated outside the stay.",
    desk: "please explain the charge dated outside the stay",
    effortNote: SUM,
  }),
  defineProfile("RM-02", {
    plainName: "Different room rates for the same room",
    explanation:
      "We compare the daily rate on each day in the same room type. The rate may change during the stay.",
    saw: "The daily rate appears to change while the room type stays the same.",
    concern: "Some days may be billed at a higher rate than the others.",
    ask: "Please explain why the daily rate changed for the same room.",
    desk: "please correct the room rate",
    effortNote: SUM,
    letterKinds: ["billing-query-list", "revised-bill-or-refund"],
  }),
  // ---------- prices ----------
  defineProfile("RX-01", {
    plainName: "A drug billed above its MRP",
    explanation: "We compare the price billed with the MRP printed on the pack.",
    saw: "The price billed appears to be above the printed MRP.",
    concern: "You may be charged more than the most a seller may ask.",
    ask: "Please bill this drug at no more than its MRP.",
    desk: "please bill the drug at its MRP",
    effortNote: SUM,
    letterKinds: ["billing-query-list", "revised-bill-or-refund"],
  }),
  defineProfile("RX-02", {
    plainName: "A drug billed above its ceiling price",
    explanation:
      "We compare the price billed with the ceiling price the government sets, plus tax.",
    saw: "The price billed appears to be above the ceiling price.",
    concern: "You may be charged more than the price allowed for this drug.",
    ask: "Please bill this drug at no more than its ceiling price.",
    desk: "please bill the drug at its ceiling price",
    effortNote: SUM,
    letterKinds: ["billing-query-list", "revised-bill-or-refund"],
  }),
  defineProfile("RX-03", {
    plainName: "The same drug at different prices",
    explanation: "We compare the price of the same drug on each line of the bill.",
    saw: "This drug appears at a higher price than on other lines.",
    concern: "Some lines may be billed at a higher price than needed.",
    ask: "Please explain why this drug has a higher price on this line.",
    desk: "please explain the higher drug price",
    effortNote: SUM,
  }),
  defineProfile("CON-03", {
    plainName: "More of an item than usual for the stay",
    explanation: "We compare how much of an item was used each day with the usual range.",
    saw: "More of this item appears to be billed than is usual for the stay.",
    concern: "Some of this item may not have been used.",
    ask: "Please explain the quantity of this item billed.",
    desk: "please explain the quantity billed",
    effortNote: TALK,
  }),
  defineProfile("CON-04", {
    plainName: "An item billed above its MRP",
    explanation: "We compare the price billed for each item with the MRP printed on it.",
    saw: "The price billed appears to be above the printed MRP.",
    concern: "You may be charged more than the most a seller may ask.",
    ask: "Please bill this item at no more than its MRP.",
    desk: "please bill the item at its MRP",
    effortNote: SUM,
    letterKinds: ["billing-query-list", "revised-bill-or-refund"],
  }),
  defineProfile("IMP-02", {
    plainName: "An implant billed above its price cap",
    explanation: "We compare the implant price with the cap the government sets, or with its MRP.",
    saw: "The implant price appears to be above its cap.",
    concern: "You may be charged more than the price allowed for this implant.",
    ask: "Please bill this implant at no more than its price cap, and share its invoice.",
    desk: "please bill the implant at its price cap",
    effortNote: DOC,
    attach: ["The bill", "The implant invoice or sticker"],
    letterKinds: ["billing-query-list", "implant-package-request", "revised-bill-or-refund"],
  }),
  // ---------- packages ----------
  defineProfile("PKG-01", {
    plainName: "The package price differs from what was agreed",
    explanation:
      "We compare the package price billed with the price in the estimate or package terms.",
    saw: "The package price appears different from the agreed price.",
    concern: "You may be charged more than the price you were told.",
    ask: "Please bill the package at the agreed price, or explain the difference.",
    desk: "please bill the package at the agreed price",
    effortNote: DOC,
    attach: ["The bill", "The package terms or estimate"],
    letterKinds: ["billing-query-list", "implant-package-request", "revised-bill-or-refund"],
  }),
  defineProfile("PKG-02", {
    plainName: "Items billed that the package may include",
    explanation:
      "We compare the items billed on their own with what the package terms say they include.",
    saw: "These items appear to be included in the package terms.",
    concern: "You may be paying twice for items in the package.",
    ask: "Please explain whether the package already includes these items.",
    desk: "please explain the items the package may include",
    effortNote: DOC,
    letterKinds: ["billing-query-list", "implant-package-request"],
  }),
  defineProfile("PKG-03", {
    plainName: "Days billed beyond the package",
    explanation: "We compare the days billed with the days the package covers.",
    saw: "More days appear to be billed than the package covers.",
    concern: "Extra days may be billed that the package covers.",
    ask: "Please explain the days billed beyond the package.",
    desk: "please explain the days beyond the package",
    effortNote: DOC,
    letterKinds: ["billing-query-list", "implant-package-request"],
  }),
  // ---------- documents (guidance) ----------
  defineProfile("DOC-01", {
    plainName: "An itemised bill would help",
    explanation:
      "Your bill may not list each charge on its own. An itemised bill lets every check run.",
    saw: "We could not find a full list of charges with dates and quantities.",
    concern: "Some checks may not run without an itemised bill.",
    ask: "Please share an itemised bill.",
    desk: "please share an itemised bill",
    effortNote: DOC,
    documentType: "itemised-bill",
    letterKinds: ["itemised-bill-request"],
  }),
  defineProfile("DOC-02", {
    plainName: "A page may be missing",
    explanation: "We check the page numbers and page totals of the bill.",
    saw: "A page appears to be missing, or a page total may not carry over.",
    concern: "Some charges may not be checked.",
    ask: "Please check that you uploaded every page of the bill.",
    whom: "family",
    desk: "please share the missing page",
    effortNote: "You can sort this out yourself.",
  }),
  defineProfile("DOC-03", {
    plainName: "Patient details differ between documents",
    explanation: "We compare the patient details on each document.",
    saw: "The patient details appear to differ between documents.",
    concern: "A document may belong to another stay.",
    ask: "Please check that every document is for this patient and stay.",
    desk: "please confirm the patient details",
    effortNote: SUM,
  }),
  defineProfile("DOC-04", {
    plainName: "Dates differ between documents",
    explanation:
      "We compare the admission and discharge dates on the bill and the discharge summary.",
    saw: "The dates appear to differ between the bill and the summary.",
    concern: "Some days may be billed that were not part of the stay.",
    ask: "Please confirm the admission and discharge dates.",
    desk: "please confirm the stay dates",
    effortNote: SUM,
  }),
  defineProfile("DOC-05", {
    plainName: "Implant papers would help",
    explanation: "An implant is billed. Its invoice or sticker shows its price and maker.",
    saw: "We could not find the implant invoice or sticker.",
    concern: "We may not be able to check the implant price without it.",
    ask: "Please share the implant invoice or sticker.",
    desk: "please share the implant invoice",
    effortNote: DOC,
    documentType: "implant-invoice",
    letterKinds: ["implant-package-request"],
  }),
  defineProfile("DOC-06", {
    plainName: "Drug details would help",
    explanation: "Some drug lines may be missing the batch, MRP or quantity.",
    saw: "Some drug lines appear to be missing details.",
    concern: "We may not be able to check these prices.",
    ask: "Please share a pharmacy bill with the batch, MRP and quantity.",
    desk: "please share the drug details",
    effortNote: DOC,
    documentType: "pharmacy-bill",
    letterKinds: ["itemised-bill-request"],
  }),
  defineProfile("DOC-07", {
    plainName: "The discharge summary may be incomplete",
    explanation:
      "We look at the discharge summary. It should list the diagnosis, what was done, the dates and a signature.",
    saw: "Some parts of the discharge summary appear to be missing.",
    concern: "Some checks may not run without them.",
    ask: "Please share a complete discharge summary.",
    desk: "please share a complete discharge summary",
    effortNote: DOC,
    documentType: "discharge-summary",
  }),
  defineProfile("DOC-08", {
    plainName: "Payment receipts would help",
    explanation: "We compare the amount paid on the bill with your receipts.",
    saw: "The amount paid appears not to match the receipts.",
    concern: "A payment may be missing from the bill.",
    ask: "Please share the receipts for every payment.",
    desk: "please share the payment receipts",
    effortNote: DOC,
    documentType: "payment-receipt",
  }),
  defineProfile("CLN-01", {
    plainName: "An item that may not fit the patient",
    explanation: "We look for items that are usually given only to another age group or gender.",
    saw: "This item appears not to fit the patient's details.",
    concern: "It may be billed in error. It is worth asking the treating doctor.",
    ask: "Please explain why this item was given.",
    whom: "patient-relations",
    desk: "please explain this item",
    effortNote: TALK,
  }),
];

/** The profile for a check ID, or undefined (BR1.3: its findings are then withheld). */
export function profileFor(checkId: string): CheckProfile | undefined {
  return CHECK_PROFILES.find((p) => p.checkId === checkId);
}
