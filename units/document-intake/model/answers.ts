// What completeFile, unlockPdf and removeFile do in each state, so a retried call after a lost
// answer never harms a good file (BR3.10; code-generation Step 5). Pure: no I/O.
import "@/units/document-intake/boundary";
import type { Failure } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { IntakeFile } from "@/units/document-intake/model/records";

/** The three operations that answer by state. */
export type StatefulOperation = "completeFile" | "unlockPdf" | "removeFile";

/**
 * What an operation does with a file in its current state:
 * - `run`: do the work of the operation;
 * - `wait`: a cut is under way; wait for it, then decide again;
 * - `done`: answer success without changing anything;
 * - `refuse`: answer the given failure without changing anything.
 */
export type StateAnswer =
  | { readonly kind: "run" }
  | { readonly kind: "wait" }
  | { readonly kind: "done" }
  | { readonly kind: "refuse"; readonly failure: Failure };

const run: StateAnswer = { kind: "run" };
const wait: StateAnswer = { kind: "wait" };
const done: StateAnswer = { kind: "done" };
const refuse = (failure: Failure): StateAnswer => ({ kind: "refuse", failure });

function refusedAnswer(file: Pick<IntakeFile, "refusalCode">): StateAnswer {
  const code = file.refusalCode ?? "FILE_DAMAGED";
  if (code === "LIMIT_PAGES") return refuse(fail("LIMIT_PAGES", "file was refused", 60));
  return refuse(fail(code, "file was refused"));
}

/** The answer-by-state table of BR3.10. */
export function answerByState(
  operation: StatefulOperation,
  file: Pick<IntakeFile, "uploadState" | "refusalCode">,
): StateAnswer {
  const state = file.uploadState;
  if (operation === "completeFile") {
    switch (state) {
      case "announced":
      case "receiving":
        return run;
      case "splitting":
        return wait;
      case "complete":
      case "released":
        return done;
      case "locked":
        return refuse(fail("PASSWORD_REQUIRED", "file is protected"));
      case "refused":
        return refusedAnswer(file);
      case "removed":
        return refuse(fail("NOT_FOUND", "file was removed"));
    }
  }
  if (operation === "unlockPdf") {
    if (state === "locked") return run;
    // An unlock under way is waited for, then answered by the state it left (reliability-design 5).
    if (state === "splitting") return wait;
    if (state === "refused" && file.refusalCode === "PASSWORD_ATTEMPTS_USED") {
      return refuse(fail("PASSWORD_ATTEMPTS_USED", "password attempts used"));
    }
    if (state === "complete" || state === "released") return done;
    return refuse(fail("VALIDATION_FAILED", "file is not waiting for a password"));
  }
  if (state === "splitting") return wait;
  if (state === "removed") return done;
  return run;
}
