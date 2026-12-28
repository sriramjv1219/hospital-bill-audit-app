// `recordDeclaration` (C7; W5; BR2.3, BR2.4, BR3.1 to BR3.7; CN-SP3, CN-SP5; code-generation
// Step 20). A field of another path is VALIDATION_FAILED; once the answers are locked,
// ANSWERS_LOCKED. Otherwise the declaration is replaced in one conditional write with `complete`
// and `declaredAt`, and an incomplete one answers DECLARATION_INCOMPLETE naming nothing but the
// code (family-ui names the missing item from its own form). No declaration value is logged.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { RecordDeclarationInput } from "@/contracts/types/interfaces/units";
import { fail, okVoid } from "@/contracts/server/errors/result";
import { RecordDeclarationInput as RecordDeclarationSchema } from "@/contracts/server/schemas/operations";
import { readDeclaration } from "@/units/session-privacy/model/declarations";
import { guarded, isActive, type ServiceContext } from "@/units/session-privacy/service/context";
import { writeWithRedecide, type DeclarationRow } from "@/units/session-privacy/store/store";

/** `recordDeclaration` (W5). */
export function recordDeclaration(
  context: ServiceContext,
  raw: RecordDeclarationInput,
): Promise<Result<void>> {
  return guarded(RecordDeclarationSchema, raw, async (input) => {
    const { sessionId, ...answers } = input;
    const written = await writeWithRedecide<Result<void>>(context.store, sessionId, (view) => {
      if (!isActive(view)) return { answer: fail("SESSION_INVALID", "session missing or ended") };
      if (view.session.answersLockedAt !== undefined) {
        return { answer: fail("ANSWERS_LOCKED", "answers are locked") };
      }
      const verdict = readDeclaration(answers);
      if (verdict.kind === "wrong-path") {
        return { answer: fail("VALIDATION_FAILED", "a field of another declaration path") };
      }
      const complete = verdict.kind === "complete";
      const declaration: DeclarationRow = {
        relationship: answers.relationship,
        authorisedToShare: answers.authorisedToShare,
        ...(answers.patientIsMinor === undefined ? {} : { patientIsMinor: answers.patientIsMinor }),
        ...(answers.guardianDeclared === undefined
          ? {}
          : { guardianDeclared: answers.guardianDeclared }),
        ...(answers.adultDeclaration === undefined
          ? {}
          : { adultDeclaration: answers.adultDeclaration }),
        complete,
        declaredAt: context.clock.now(),
      };
      return {
        write: { declaration },
        then: complete
          ? okVoid()
          : fail("DECLARATION_INCOMPLETE", "a required declaration is missing"),
      };
    });
    return written.ok ? written.value : written;
  });
}
