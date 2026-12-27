// The gates of a session (W6; BR4.1, BR9.1, BR9.2; CN-SP2). Pure: computed from what the store holds.
import type { SessionGates } from "@/contracts/types/interfaces/units";

/** What the gates are computed from: the consent record, the declaration and the beta switch. */
export interface GateInputs {
  /** The consent record, when the family has answered the notice. */
  readonly consent?: {
    readonly processingConsent: "given" | "declined";
    /** True once a beta answer (agree or decline) is recorded. */
    readonly betaAnswered: boolean;
  };
  /** True when the stored declaration is complete; absent before the first answer. */
  readonly declarationComplete?: boolean;
  /** The closed-beta switch (fixed off outside `test`, AC9.5.3). */
  readonly betaEnabled: boolean;
}

/**
 * The four gates. The notice is shown exactly when a consent record exists (it is created only
 * with `noticeShown` true, BR2.1). `betaAnswered` is true while the beta switch is off, so the beta
 * never blocks an upload outside the closed beta (BR9.1).
 */
export function gatesFrom(inputs: GateInputs): SessionGates {
  const consent = inputs.consent;
  return {
    noticeShown: consent !== undefined,
    processingConsent: consent?.processingConsent === "given",
    declarationsComplete: inputs.declarationComplete === true,
    betaAnswered: !inputs.betaEnabled || consent?.betaAnswered === true,
  };
}

/** The consent gate: the notice shown and processing consent given (gate level `consent`). */
export function consentPassed(gates: SessionGates): boolean {
  return gates.noticeShown && gates.processingConsent;
}

/** Every gate (gate level `all`): what `lockAnswers` checks before it locks (CN-SP6). */
export function allGatesPassed(gates: SessionGates): boolean {
  return consentPassed(gates) && gates.declarationsComplete && gates.betaAnswered;
}
