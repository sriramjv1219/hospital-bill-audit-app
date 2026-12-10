import "@/units/findings-report/boundary";
import type { GuidanceText } from "@/units/findings-report/model/catalogue";

/*
 * Guidance texts (entities.md GuidanceText). Founder-owned wording, drafted from the design and
 * the PRD; the founder approves it through the pull request (NFR17.2). No text suggests delaying
 * payment or discharge (C10, BR12.2).
 */

const v = "1";

export const GUIDANCE: readonly GuidanceText[] = [
  {
    guidanceId: "limitations-reading",
    topic: "limitations",
    text: "We read your bill with a computer. Some lines may be read wrongly, so check each point against your bill.",
    version: v,
  },
  {
    guidanceId: "limitations-scope",
    topic: "limitations",
    text: "We check hospital billing only. We do not judge the care given or what your insurance covers.",
    version: v,
  },
  {
    guidanceId: "scope",
    topic: "scope",
    text: "This checks hospital billing only, not insurance coverage.",
    version: v,
  },
  {
    guidanceId: "disclaimer-report",
    topic: "disclaimer",
    text: "This report is for your information. It is not legal, medical or financial advice. The hospital may have reasons we cannot see.",
    version: v,
  },
  {
    guidanceId: "disclaimer-letter",
    topic: "disclaimer",
    text: "This letter was drafted with a free bill-checking tool from the family's own bill. It asks questions and does not make claims.",
    version: v,
  },
  {
    guidanceId: "after-payment",
    topic: "after-payment",
    text: "You can still raise any of these points after the bill is paid. Paying the bill does not stop you from asking.",
    version: v,
  },
  {
    guidanceId: "complex",
    topic: "complex",
    text: "Some points need a doctor's view. You may want to ask the treating doctor or patient relations, or get advice you trust.",
    version: v,
  },
  {
    guidanceId: "nppa-pointer",
    topic: "nppa-pointer",
    text: "A drug or device may be billed above its printed or capped price. You can also tell the National Pharmaceutical Pricing Authority (NPPA) at https://nppa.gov.in.",
    version: v,
  },
  {
    guidanceId: "no-findings",
    topic: "no-findings",
    text: "We did not find anything to correct or ask about in the checks we could run.",
    version: v,
  },
  {
    guidanceId: "no-findings-withheld",
    topic: "no-findings",
    text: "We found something we could not show you, so we cannot say the bill is clear. See the checks list.",
    version: v,
  },
  {
    guidanceId: "total-not-read",
    topic: "no-findings",
    text: "We could not read the bill's total, so we show only the parts we could add up.",
    version: v,
  },
  {
    guidanceId: "credit-note",
    topic: "no-findings",
    text: "The bill has credits larger than the money we could explain, so some amounts are lower to keep the total right.",
    version: v,
  },
  {
    guidanceId: "headline-findings",
    topic: "no-findings",
    text: "We found some points you may want to ask the hospital about.",
    version: v,
  },
  {
    guidanceId: "folded-group",
    topic: "folded-group",
    text: "We are less sure about these points. You may still ask about them.",
    version: v,
  },
  {
    guidanceId: "not-run-reason",
    topic: "not-run-reason",
    text: "Some checks could not run. Adding a document or confirming details may let them run.",
    version: v,
  },
];

/** The guidance text with this ID. */
export function guidance(id: string, bereaved = false): string {
  const entry = GUIDANCE.find((g) => g.guidanceId === id);
  if (!entry) throw new Error(`no guidance ${id}`);
  return bereaved && entry.bereaved ? entry.bereaved : entry.text;
}
