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

/** The three adult declarations (session-privacy BR3.5, CN-SP3), one tick box each. */
export const ADULT_DECLARATIONS = [
  "patient-agrees",
  "patient-cannot-decide",
  "patient-has-passed-away",
] as const;

export type AdultDeclaration = (typeof ADULT_DECLARATIONS)[number];

export interface DeclarationAnswers {
  readonly relationship: Relationship;
  readonly authorisedToShare: boolean;
  readonly patientIsMinor: boolean;
  readonly guardianDeclared: boolean;
  /** The adult tick boxes ticked; exactly one is sent (BR3.5). */
  readonly adultDeclaration: readonly AdultDeclaration[];
}

/** True when the user must tick one adult declaration: someone else's bill, patient 18 or over. */
export function needsAdultDeclaration(d: DeclarationAnswers): boolean {
  return d.relationship !== "self" && !d.patientIsMinor;
}

/** The answers with `value` ticked or cleared. */
export function withAdultDeclaration(
  d: DeclarationAnswers,
  value: AdultDeclaration,
  ticked: boolean,
): DeclarationAnswers {
  const rest = d.adultDeclaration.filter((v) => v !== value);
  return { ...d, adultDeclaration: ticked ? [...rest, value] : rest };
}

/** The catalogue key of an adult declaration's label; the passed-away one names the relationship. */
export function adultDeclarationLabel(
  value: AdultDeclaration,
  relationship: Relationship,
): TextKey {
  if (value === "patient-has-passed-away") return `start.adult.passed-away.${relationship}`;
  return `start.adult.${value}`;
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
  if (d.patientIsMinor && d.relationship !== "self" && !d.guardianDeclared) {
    problems.push("start.need-guardian");
  }
  if (needsAdultDeclaration(d)) {
    if (d.adultDeclaration.length === 0) problems.push("start.need-adult-declaration");
    if (d.adultDeclaration.length > 1) problems.push("start.one-adult-declaration");
  }
  return problems;
}

/**
 * The `POST /api/declaration` body (CN-SP3): only the fields of the chosen path are sent.
 * `Mine` sends no age answer; a minor sends the guardian declaration; an adult sends exactly
 * one `adultDeclaration`, the one tick box ticked (the form refuses zero or two first).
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
  } else if (d.adultDeclaration.length === 1) {
    body.adultDeclaration = d.adultDeclaration[0];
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
