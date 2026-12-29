import "server-only";

/** One walking-skeleton stand-in (entities.md, StandIn). */
export interface StandInEntry {
  readonly standsInFor: string;
  readonly contract: string;
  readonly holdsSessionData: boolean;
}

/**
 * The stand-ins the skeleton wires so it runs end to end (functional-spec.md section 7). Bolt 1
 * wired seven; bill-analysis replaced its own in Bolt 2, feedback-insights its own in Bolt 22,
 * case-processing its own in Bolt 31, session-privacy its own in its code generation (Step 55)
 * and family-ui its own with the last seven C1 routes (family-ui W26, code generation Step 10),
 * leaving two. None may be wired at launch (BR10.6).
 */
export const STAND_INS: readonly StandInEntry[] = Object.freeze([
  { standsInFor: "document-intake", contract: "C8", holdsSessionData: true },
  { standsInFor: "findings-report", contract: "C11", holdsSessionData: true },
]);
