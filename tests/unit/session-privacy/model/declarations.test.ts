// Step 8: the three declaration paths of W5 (BR3.1 to BR3.7; CN-SP3), with property tests.
import fc from "fast-check";
import type { DeclarationBody } from "@/contracts/types/shapes";
import { patientDeceasedFrom, readDeclaration } from "@/units/session-privacy/model/declarations";

const OTHERS = [
  "spouse",
  "parent",
  "child",
  "other-family",
  "authorised-representative",
  "professional",
] as const;
const ADULT = ["patient-agrees", "patient-cannot-decide", "patient-has-passed-away"] as const;

describe("declarations", () => {
  it.each<[string, DeclarationBody, ReturnType<typeof readDeclaration>]>([
    [
      "Mine",
      { relationship: "self", authorisedToShare: true },
      { kind: "complete", patientDeceased: false },
    ],
    [
      "Mine without the authorisation",
      { relationship: "self", authorisedToShare: false },
      { kind: "incomplete", missing: "authorisedToShare" },
    ],
    [
      "a minor with the guardian declaration",
      {
        relationship: "parent",
        authorisedToShare: true,
        patientIsMinor: true,
        guardianDeclared: true,
      },
      { kind: "complete", patientDeceased: false },
    ],
    [
      "a minor without it",
      {
        relationship: "parent",
        authorisedToShare: true,
        patientIsMinor: true,
        guardianDeclared: false,
      },
      { kind: "incomplete", missing: "guardianDeclared" },
    ],
    [
      "an adult who cannot decide",
      {
        relationship: "authorised-representative",
        authorisedToShare: true,
        patientIsMinor: false,
        adultDeclaration: "patient-cannot-decide",
      },
      { kind: "complete", patientDeceased: false },
    ],
    [
      "an adult who has passed away",
      {
        relationship: "child",
        authorisedToShare: true,
        patientIsMinor: false,
        adultDeclaration: "patient-has-passed-away",
      },
      { kind: "complete", patientDeceased: true },
    ],
    [
      "an adult with no declaration",
      { relationship: "spouse", authorisedToShare: true, patientIsMinor: false },
      { kind: "incomplete", missing: "adultDeclaration" },
    ],
    [
      "someone else with no age answer",
      { relationship: "professional", authorisedToShare: true },
      { kind: "incomplete", missing: "patientIsMinor" },
    ],
    [
      "Mine with an age answer",
      { relationship: "self", authorisedToShare: true, patientIsMinor: false },
      { kind: "wrong-path", field: "patientIsMinor" },
    ],
    [
      "a minor with an adult declaration",
      {
        relationship: "parent",
        authorisedToShare: true,
        patientIsMinor: true,
        guardianDeclared: true,
        adultDeclaration: "patient-agrees",
      },
      { kind: "wrong-path", field: "adultDeclaration" },
    ],
    [
      "an adult with the guardian field",
      {
        relationship: "spouse",
        authorisedToShare: true,
        patientIsMinor: false,
        guardianDeclared: true,
        adultDeclaration: "patient-agrees",
      },
      { kind: "wrong-path", field: "guardianDeclared" },
    ],
    [
      "no age answer with a guardian field",
      { relationship: "spouse", authorisedToShare: true, guardianDeclared: true },
      { kind: "wrong-path", field: "guardianDeclared" },
    ],
  ])("%s", (_name, declaration, expected) => {
    expect(readDeclaration(declaration)).toEqual(expected);
  });

  it("refuses a wrong-path field before it names a missing item", () => {
    expect(
      readDeclaration({
        relationship: "self",
        authorisedToShare: false,
        adultDeclaration: "patient-agrees",
      }),
    ).toEqual({ kind: "wrong-path", field: "adultDeclaration" });
  });

  it("derives patientDeceased only from a complete passed-away declaration", () => {
    expect(
      patientDeceasedFrom({ complete: true, adultDeclaration: "patient-has-passed-away" }),
    ).toBe(true);
    expect(
      patientDeceasedFrom({ complete: false, adultDeclaration: "patient-has-passed-away" }),
    ).toBe(false);
    expect(patientDeceasedFrom({ complete: true, adultDeclaration: "patient-agrees" })).toBe(false);
    expect(patientDeceasedFrom({ complete: true })).toBe(false);
  });

  it("holds for every combination: one path's fields only, and deceased only when passed away", () => {
    const answer = fc.record(
      {
        relationship: fc.constantFrom("self" as const, ...OTHERS),
        authorisedToShare: fc.boolean(),
        patientIsMinor: fc.boolean(),
        guardianDeclared: fc.boolean(),
        adultDeclaration: fc.constantFrom(...ADULT),
      },
      { requiredKeys: ["relationship", "authorisedToShare"] },
    );
    fc.assert(
      fc.property(answer, (d) => {
        const verdict = readDeclaration(d);
        if (verdict.kind === "complete") {
          expect(d.authorisedToShare).toBe(true);
          expect(verdict.patientDeceased).toBe(d.adultDeclaration === "patient-has-passed-away");
          if (d.relationship === "self") {
            expect([d.patientIsMinor, d.guardianDeclared, d.adultDeclaration]).toEqual([
              undefined,
              undefined,
              undefined,
            ]);
          } else if (d.patientIsMinor) {
            expect([d.guardianDeclared, d.adultDeclaration]).toEqual([true, undefined]);
          } else {
            expect(d.patientIsMinor).toBe(false);
            expect(d.guardianDeclared).toBeUndefined();
            expect(d.adultDeclaration).toBeDefined();
          }
        }
        if (verdict.kind === "wrong-path") expect(d[verdict.field]).toBeDefined();
      }),
    );
  });
});
