// Checks on the start screen's consent and declaration answers, before anything is sent.
// The server checks the same answers again and is the one that decides (US1.4 to US1.7).
import { TEXT_VERSIONS, type TextKey } from "@/text/catalogue";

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

/**
 * The `POST /api/declaration` body (CN-SP3): only the fields of the chosen path are sent.
 * `Mine` sends no age answer; a minor sends the guardian declaration; an adult sends exactly
 * one `adultDeclaration` (the passed-away tick box, else the patient-agrees tick box). The
 * three adult tick boxes come with family-ui's screens (plan Step 27).
 */
export function declarationBody(d: DeclarationAnswers): Record<string, unknown> {
  const body: Record<string, unknown> = {
    relationship: d.relationship,
    authorisedToShare: d.authorisedToShare,
  };
  if (d.relationship === "self") return body;
  body.patientIsMinor = d.patientIsMinor;
  if (d.patientIsMinor) {
    body.guardianDeclared = d.guardianDeclared;
  } else if (d.patientDeceased) {
    body.adultDeclaration = "patient-has-passed-away";
  } else if (d.adultConsentOrAuthorityDeclared) {
    body.adultDeclaration = "patient-agrees";
  }
  return body;
}

/** The `POST /api/consent` body (CN-SP4): the answers and the version IDs of the texts shown. */
export function consentBody(c: ConsentAnswers): Record<string, unknown> {
  return {
    noticeShown: c.noticeShown,
    processingConsent: c.processingConsent,
    noticeVersion: TEXT_VERSIONS.notice,
    consentWordingVersion: TEXT_VERSIONS.consentWording,
  };
}
