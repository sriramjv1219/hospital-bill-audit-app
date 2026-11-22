// Checks on the start screen's consent and declaration answers, before anything is sent.
// The server checks the same answers again and is the one that decides (US1.4 to US1.7).
import type { TextKey } from "@/text/catalogue";

/** Who the patient is to the user (C1 Relationship). */
export const RELATIONSHIPS = [
  "self",
  "spouse",
  "parent",
  "child",
  "other-family",
  "authorised-representative",
  "professional",
] as const;

export type Relationship = (typeof RELATIONSHIPS)[number];

export interface ConsentAnswers {
  readonly noticeShown: boolean;
  readonly processingConsent: boolean;
}

export interface DeclarationAnswers {
  readonly relationship: Relationship;
  readonly authorisedToShare: boolean;
  readonly patientIsMinor: boolean;
  readonly guardianDeclared: boolean;
  readonly patientDeceased: boolean;
  readonly adultConsentOrAuthorityDeclared: boolean;
}

/** True when the user must declare the adult patient's consent or their own authority. */
export function needsAdultConsent(d: DeclarationAnswers): boolean {
  return d.relationship !== "self" && !d.patientIsMinor && !d.patientDeceased;
}

/** What is missing from the consent answers, as catalogue keys (empty when complete). */
export function consentProblems(c: ConsentAnswers): TextKey[] {
  const problems: TextKey[] = [];
  if (!c.noticeShown) problems.push("start.need-notice");
  if (!c.processingConsent) problems.push("start.need-consent");
  return problems;
}

/** What is missing from the declarations, as catalogue keys (empty when complete). */
export function declarationProblems(d: DeclarationAnswers): TextKey[] {
  const problems: TextKey[] = [];
  if (!d.authorisedToShare) problems.push("start.need-authorised");
  if (d.patientIsMinor && !d.guardianDeclared) problems.push("start.need-guardian");
  if (needsAdultConsent(d) && !d.adultConsentOrAuthorityDeclared) {
    problems.push("start.need-adult-consent");
  }
  return problems;
}

/** The `POST /api/declaration` body: only the declarations that apply are sent. */
export function declarationBody(d: DeclarationAnswers): Record<string, unknown> {
  const body: Record<string, unknown> = {
    relationship: d.relationship,
    authorisedToShare: d.authorisedToShare,
    patientIsMinor: d.patientIsMinor,
    patientDeceased: d.patientDeceased,
  };
  if (d.patientIsMinor) body.guardianDeclared = d.guardianDeclared;
  if (needsAdultConsent(d))
    body.adultConsentOrAuthorityDeclared = d.adultConsentOrAuthorityDeclared;
  return body;
}
