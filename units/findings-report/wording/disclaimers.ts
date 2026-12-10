import "@/units/findings-report/boundary";
import { guidance } from "@/units/findings-report/wording/guidance";

/*
 * Disclaimers (BR8.4, BR10.5): one for every report part set and one for every letter, kept
 * apart from the letter's editable body. Founder-owned wording (NFR17.2).
 */

/** The report's disclaimers, shown last (BR8.4). */
export const REPORT_DISCLAIMERS: readonly string[] = [
  guidance("disclaimer-report"),
  guidance("scope"),
];

/** Every letter's disclaimer, kept outside the editable body (BR10.5). */
export const LETTER_DISCLAIMER = guidance("disclaimer-letter");
