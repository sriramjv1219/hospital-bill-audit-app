import "server-only";
import type { ResidencyDecisionRecord } from "@/units/test-set-quality/model/entities";

/** In force: a recorded decision that has not been withdrawn (BR10.2). */
export function inForce(decision: ResidencyDecisionRecord | undefined): boolean {
  return decision !== undefined && decision.withdrawnAt === undefined;
}

/** A real bill (consented or beta) may be taken only while a decision is in force (BR1.3, BR10.2). */
export function canRegisterReal(decision: ResidencyDecisionRecord | undefined): boolean {
  return inForce(decision);
}
