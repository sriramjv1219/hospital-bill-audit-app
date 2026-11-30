import "server-only";

/** One walking-skeleton stand-in (entities.md, StandIn). */
export interface StandInEntry {
  readonly standsInFor: string;
  readonly contract: string;
  readonly holdsSessionData: boolean;
}

/**
 * The stand-ins the skeleton wires so it runs end to end (functional-spec.md section 7). Bolt 1
 * wired seven; bill-analysis replaced its own in Bolt 2, leaving six. None may be wired at
 * launch (BR10.6).
 */
export const STAND_INS: readonly StandInEntry[] = Object.freeze([
  { standsInFor: "session-privacy", contract: "C7", holdsSessionData: true },
  { standsInFor: "document-intake", contract: "C8", holdsSessionData: true },
  { standsInFor: "case-processing", contract: "C9", holdsSessionData: true },
  { standsInFor: "findings-report", contract: "C11", holdsSessionData: true },
  { standsInFor: "family-ui", contract: "C1 subset", holdsSessionData: false },
  {
    standsInFor: "feedback-insights",
    contract: "C12 SessionDataOwner only",
    holdsSessionData: false,
  },
]);
