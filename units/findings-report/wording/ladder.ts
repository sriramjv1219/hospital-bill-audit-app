import "@/units/findings-report/boundary";
import type { GrievanceStepKey } from "@/contracts/server/vocabulary/vocabulary";

/*
 * The escalation ladder text for the six steps (BR13.1). Founder-owned wording (NFR17.2). No step
 * is an insurer, TPA or HR (AC4.9.3).
 */

/** Who each step is and when it applies, in ladder order. */
export const LADDER_TEXT: readonly {
  readonly step: GrievanceStepKey;
  readonly whoText: string;
  readonly whenApplicable?: string;
}[] = [
  { step: "billing-desk", whoText: "The hospital billing desk" },
  { step: "patient-relations", whoText: "Patient relations or the help desk" },
  { step: "medical-superintendent", whoText: "The medical superintendent or grievance officer" },
  {
    step: "state-authority",
    whoText: "Your State's health authority",
    whenApplicable: "Where your State has one",
  },
  {
    step: "nppa",
    whoText: "The National Pharmaceutical Pricing Authority (NPPA)",
    whenApplicable: "For drug and device prices",
  },
  { step: "consumer-commission", whoText: "The Consumer Commission (https://edaakhil.nic.in)" },
];

/** The deadline text when the grievance timelines give a number of days (AC5.8.2). */
export function deadlineText(days: number): string {
  return `Expect a reply within ${days} ${days === 1 ? "day" : "days"}`;
}

/** The fallback when a step has no published deadline (BR13.1). */
export const NO_DEADLINE_TEXT =
  "No deadline is published for this step; ask when you can expect a reply";
