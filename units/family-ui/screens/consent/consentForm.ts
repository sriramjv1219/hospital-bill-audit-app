// M2's answers and their checks (W2; US1.4 to US1.7; BR1.3, BR9.2; frontend-components section
// 5). The checks run before anything is sent; the server checks again and decides. The bodies
// send only the fields of the chosen path (session-privacy CN-SP3) and the version IDs of the
// texts shown (CN-SP4).
import { TEXT_VERSIONS, type TextKey } from "@/text/catalogue";

/** "Whose bill is this?" (C1 Relationship), in screen order. */
export const RELATIONSHIPS = [
  "self",
  "spouse",
  "parent",
  "child",
  "other-family",
  "authorised-representative",
  "professional",
] as const;
/** One relationship. */
export type Relationship = (typeof RELATIONSHIPS)[number];

/** The three adult statements (session-privacy BR3.5): exactly one is chosen. */
export const ADULT_DECLARATIONS = [
  "patient-agrees",
  "patient-cannot-decide",
  "patient-has-passed-away",
] as const;
/** One adult statement. */
export type AdultDeclaration = (typeof ADULT_DECLARATIONS)[number];

/** The answers on M2; nothing is chosen or ticked until the family does it. */
export interface ConsentForm {
  readonly relationship?: Relationship;
  readonly minor?: "yes" | "no";
  readonly adult?: AdultDeclaration;
  readonly guardian: boolean;
  readonly authorised: boolean;
  readonly agree: boolean;
}

/** The empty form. */
export const EMPTY_FORM: ConsentForm = { guardian: false, authorised: false, agree: false };

/** The fields that can carry an error, in screen order (focus goes to the first). */
export const FORM_FIELDS = ["relationship", "minor", "guardian", "adult", "authorised"] as const;
/** One field with an error. */
export type FormField = (typeof FORM_FIELDS)[number];

/** True when the "under 18" question applies: anyone but "Mine". */
export function asksAge(form: ConsentForm): boolean {
  return form.relationship !== undefined && form.relationship !== "self";
}

/** The catalogue key of a relationship's label (the possessive labels of CN-FU3). */
export function relationshipLabel(value: Relationship): TextKey {
  return `start.relationship.${value}`;
}

/** The catalogue key of an adult statement's label; the passed-away text names the relationship. */
export function adultLabel(value: AdultDeclaration, relationship: Relationship): TextKey {
  if (value === "patient-has-passed-away") return `start.adult.passed-away.${relationship}`;
  return `start.adult.${value}`;
}

/** What is missing, by field, as catalogue keys (empty when the declarations are complete). */
export function formProblems(form: ConsentForm): Partial<Record<FormField, TextKey>> {
  const problems: Partial<Record<FormField, TextKey>> = {};
  if (!form.relationship) problems.relationship = "family.consent.need-whose-bill";
  if (asksAge(form)) {
    if (!form.minor) problems.minor = "family.consent.need-under-18";
    if (form.minor === "yes" && !form.guardian) problems.guardian = "start.need-guardian";
    if (form.minor === "no" && !form.adult) problems.adult = "start.need-adult-declaration";
  }
  if (!form.authorised) problems.authorised = "family.common.required-tick";
  return problems;
}

/** The first field with a problem, for focus (BR10.3). */
export function firstProblem(problems: Partial<Record<FormField, TextKey>>): FormField | undefined {
  return FORM_FIELDS.find((f) => problems[f] !== undefined);
}

/** The `POST /consent` body (CN-SP4): the notice was shown on M1 in this tab (BR1.9). */
export function consentBody(agree: boolean): Record<string, unknown> {
  return {
    noticeShown: true,
    processingConsent: agree,
    noticeVersion: TEXT_VERSIONS.notice,
    consentWordingVersion: TEXT_VERSIONS.consentWording,
  };
}

/**
 * The `POST /declaration` body (CN-SP3): "Mine" sends no age answer; a minor sends the guardian
 * declaration; an adult sends exactly the one statement chosen.
 */
export function declarationBody(form: ConsentForm): Record<string, unknown> {
  const body: Record<string, unknown> = {
    relationship: form.relationship,
    authorisedToShare: form.authorised,
  };
  if (!asksAge(form)) return body;
  body.patientIsMinor = form.minor === "yes";
  if (form.minor === "yes") body.guardianDeclared = form.guardian;
  else if (form.adult) body.adultDeclaration = form.adult;
  return body;
}

/** The `POST /beta-consent` body (CN-SP7): the answer and the beta text's version ID. */
export function betaBody(agree: boolean): Record<string, unknown> {
  return { agree, betaTextVersion: TEXT_VERSIONS.beta };
}
