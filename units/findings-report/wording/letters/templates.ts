import "@/units/findings-report/boundary";
import type { LetterTemplate, Template } from "@/units/findings-report/model/catalogue";
import { LETTER_TITLES } from "@/units/findings-report/wording/labels";
import { LETTER_DISCLAIMER } from "@/units/findings-report/wording/disclaimers";

/*
 * The five letter templates (BR10.1, BR10.7), each with its wording for a family whose patient
 * has passed away. The disclaimer is kept apart from the editable body (BR10.5). The family's own
 * details are placeholders. Founder-owned wording (NFR17.2); no text suggests delaying payment or
 * discharge (C10, BR12.2).
 */

const v = "1";

function frame(to: string, opening: string, ask: string, bereavedOpening: string) {
  const head: Template = [
    { slot: "date" },
    "\n\nTo ",
    to,
    ",\n",
    { slot: "hospital" },
    "\n\nPatient: ",
    { slot: "patientName" },
    "\nBill numbers: ",
    { slot: "billNumbers" },
    "\n\n",
  ];
  const tail: Template = [
    "\n\n",
    ask,
    "\n\nThank you,\n",
    { slot: "familyName" },
    "\n",
    { slot: "familyContact" },
  ];
  return {
    body: [...head, opening, "\n\n", { slot: "findingSentences" }, ...tail] as Template,
    bereavedBody: [
      ...head,
      bereavedOpening,
      "\n\n",
      { slot: "findingSentences" },
      ...tail,
    ] as Template,
  };
}

const BEREAVED = "I am writing as family of the patient, who has passed away. ";

export const LETTER_TEMPLATES: readonly LetterTemplate[] = [
  {
    templateId: "letter-itemised-bill-request",
    letterType: "itemised-bill-request",
    addressedTo: "billing-desk",
    title: LETTER_TITLES["itemised-bill-request"],
    ...frame(
      "the Billing Desk",
      "I am writing about the bill for the stay. Please share an itemised bill that lists each charge on its own line, with dates and quantities.",
      "Please share the itemised bill so we can go through it together.",
      `${BEREAVED}Please share an itemised bill that lists each charge on its own line, with dates and quantities.`,
    ),
    disclaimer: LETTER_DISCLAIMER,
    version: v,
  },
  {
    templateId: "letter-billing-query-list",
    letterType: "billing-query-list",
    addressedTo: "billing-desk",
    title: LETTER_TITLES["billing-query-list"],
    ...frame(
      "the Billing Desk",
      "I am writing about the bill for the stay. I have some questions about these charges:",
      "Please explain or correct these points. I am happy to meet to go through them.",
      `${BEREAVED}I have some questions about these charges:`,
    ),
    disclaimer: LETTER_DISCLAIMER,
    version: v,
  },
  {
    templateId: "letter-implant-package-request",
    letterType: "implant-package-request",
    addressedTo: "billing-desk",
    title: LETTER_TITLES["implant-package-request"],
    ...frame(
      "the Billing Desk",
      "I am writing about the bill for the stay. Please share the implant invoice or sticker, and the package terms, for these charges:",
      "Please share these documents so we can check the charges.",
      `${BEREAVED}Please share the implant invoice or sticker, and the package terms, for these charges:`,
    ),
    disclaimer: LETTER_DISCLAIMER,
    version: v,
  },
  {
    templateId: "letter-revised-bill-or-refund",
    letterType: "revised-bill-or-refund",
    addressedTo: "billing-desk",
    title: LETTER_TITLES["revised-bill-or-refund"],
    ...frame(
      "the Billing Desk",
      "I am writing about the bill for the stay. These charges appear to be wrong:",
      "Please send a revised bill, or a refund of any amount paid that was charged in error.",
      `${BEREAVED}These charges appear to be wrong:`,
    ),
    disclaimer: LETTER_DISCLAIMER,
    version: v,
  },
  {
    templateId: "letter-grievance-escalation",
    letterType: "grievance-escalation",
    addressedTo: "medical-superintendent",
    title: LETTER_TITLES["grievance-escalation"],
    ...frame(
      "the Medical Superintendent or Grievance Officer",
      "I raised these points with the billing desk and would like them reviewed:",
      "Please review these points and reply in writing with the outcome.",
      `${BEREAVED}I raised these points with the billing desk and would like them reviewed:`,
    ),
    disclaimer: LETTER_DISCLAIMER,
    version: v,
  },
];
