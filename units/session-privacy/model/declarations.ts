// The three declaration paths of W5 (BR3.1 to BR3.7; CN-SP3; functional-design Q1 A). Pure.
import type { DeclarationBody } from "@/contracts/types/shapes";

/** The item a declaration is missing, so family-ui can name it next to the question (AC1.5.2). */
export type DeclarationMissing =
  "authorisedToShare" | "patientIsMinor" | "guardianDeclared" | "adultDeclaration";

/** A field that belongs to another path (BR3.2: refused with `VALIDATION_FAILED`). */
export type WrongPathField = "patientIsMinor" | "guardianDeclared" | "adultDeclaration";

/** What a declaration answer reads as. */
export type DeclarationVerdict =
  | { readonly kind: "complete"; readonly patientDeceased: boolean }
  | { readonly kind: "incomplete"; readonly missing: DeclarationMissing }
  | { readonly kind: "wrong-path"; readonly field: WrongPathField };

const present = (value: unknown) => value !== undefined;

/** The first field of another path in `d`, if any. A wrong-path field is refused before anything else. */
function wrongPathField(d: DeclarationBody): WrongPathField | undefined {
  if (d.relationship === "self") {
    const fields: WrongPathField[] = ["patientIsMinor", "guardianDeclared", "adultDeclaration"];
    return fields.find((field) => present(d[field]));
  }
  if (d.patientIsMinor === true && present(d.adultDeclaration)) return "adultDeclaration";
  if (d.patientIsMinor === false && present(d.guardianDeclared)) return "guardianDeclared";
  if (d.patientIsMinor === undefined) {
    if (present(d.guardianDeclared)) return "guardianDeclared";
    if (present(d.adultDeclaration)) return "adultDeclaration";
  }
  return undefined;
}

/**
 * Reads a declaration (W5 step 2). `self` needs only the authorisation; anyone else answers whether
 * the patient is under 18, then a minor needs the guardian declaration and an adult exactly one
 * `adultDeclaration` (the schema allows only one value). `patientDeceased` is true only for a
 * complete `patient-has-passed-away` declaration (BR3.7).
 */
export function readDeclaration(d: DeclarationBody): DeclarationVerdict {
  const field = wrongPathField(d);
  if (field) return { kind: "wrong-path", field };
  if (d.authorisedToShare !== true) return { kind: "incomplete", missing: "authorisedToShare" };
  if (d.relationship === "self") return { kind: "complete", patientDeceased: false };
  if (d.patientIsMinor === undefined) return { kind: "incomplete", missing: "patientIsMinor" };
  if (d.patientIsMinor) {
    return d.guardianDeclared === true
      ? { kind: "complete", patientDeceased: false }
      : { kind: "incomplete", missing: "guardianDeclared" };
  }
  if (d.adultDeclaration === undefined) return { kind: "incomplete", missing: "adultDeclaration" };
  return { kind: "complete", patientDeceased: d.adultDeclaration === "patient-has-passed-away" };
}

/** `patientDeceased` from a stored declaration: complete and `patient-has-passed-away` (BR3.7). */
export function patientDeceasedFrom(stored: {
  readonly complete: boolean;
  readonly adultDeclaration?: DeclarationBody["adultDeclaration"];
}): boolean {
  return stored.complete && stored.adultDeclaration === "patient-has-passed-away";
}
