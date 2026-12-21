// W5 `unlockPdf` (code-generation Step 42; BR3.10, BR5.1 to BR5.5; NFR7.11, NFR8.7;
// reliability-design sections 3 and 5; security-design section 10). By state first: a refused
// file answers its code, a complete or released one success, a cut under way is waited for, and
// anything but `locked` is VALIDATION_FAILED. Then one cut with this one password, from `locked`:
// a wrong password goes back to `locked` and counts in `wrongPasswordCount` only, never as a split
// attempt; the fifth refuses the file with PASSWORD_ATTEMPTS_USED and deletes its bytes; the right
// one continues from completion step 5, and the original is deleted once the parts exist, in a
// beta session too (BR5.5).
//
// The password goes only to the renderer's standard input, after the 4-byte length, in the
// renderer client. It is never in an argument, an environment variable, a log line, an error, a
// metric label or the store. The buffer the unit holds is overwritten when the call ends, whatever
// the answer.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { UnlockPdfInput } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { MAX_SPLIT_ATTEMPTS } from "@/units/document-intake/files/keys";
import { answerByState } from "@/units/document-intake/model/answers";
import { CUT_WAIT_REASON } from "@/units/document-intake/telemetry/events";
import {
  waitWhileSplitting,
  type IntakeDeps,
  type NameMatches,
} from "@/units/document-intake/uploads/context";
import { cutAndCommit, refuseFile } from "@/units/document-intake/uploads/complete";

const SESSION_ENDING = () => fail("SESSION_INVALID", "the session's deletion has started");

/** The password's bytes, for this one attempt: the caller's own buffer, or a fresh one from a string. */
export function passwordBytes(password: string | Uint8Array): Uint8Array {
  return typeof password === "string" ? new TextEncoder().encode(password) : password;
}

/** W5 for one call. The password buffer is overwritten before this answers. */
export async function unlockPdf(
  deps: IntakeDeps,
  names: NameMatches,
  input: UnlockPdfInput,
): Promise<{ result: Result<void>; waited: boolean }> {
  const password = passwordBytes(input.password);
  try {
    return await unlockOnce(deps, names, input, password);
  } finally {
    password.fill(0);
  }
}

async function unlockOnce(
  deps: IntakeDeps,
  names: NameMatches,
  input: UnlockPdfInput,
  password: Uint8Array,
): Promise<{ result: Result<void>; waited: boolean }> {
  let waited = false;
  // At most one bounded wait, as for completion (reliability-design section 5).
  for (let round = 0; round < 2; round += 1) {
    const checked = await deps.store.withSessionLock(input.sessionId, {}, async (tx) => {
      const checklist = await tx.checklist();
      if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
      const file = await tx.file(input.fileId);
      if (!file) return fail("NOT_FOUND", "no such file");
      return ok(file);
    });
    if (!checked.ok) return { result: checked, waited };
    let file = checked.value;
    let answer = answerByState("unlockPdf", file);
    if (answer.kind === "wait") {
      if (waited) return { result: fail("STORE_UNAVAILABLE", CUT_WAIT_REASON), waited };
      waited = true;
      const after = await waitWhileSplitting(deps, input.sessionId, input.fileId);
      if (!after.ok) return { result: after, waited };
      if (!after.value) return { result: fail("NOT_FOUND", "no such file"), waited };
      file = after.value;
      answer = answerByState("unlockPdf", file);
    }
    if (answer.kind === "done") return { result: ok(undefined), waited };
    if (answer.kind === "refuse") return { result: answer.failure, waited };
    if (answer.kind === "wait")
      return { result: fail("STORE_UNAVAILABLE", CUT_WAIT_REASON), waited };

    // Platform failures never use an attempt up (R-04, R-13); if they ever had, a sixth cut is
    // refused as for completion, so the key space stays bounded (reliability-design section 3).
    if (file.splitAttempt >= MAX_SPLIT_ATTEMPTS) {
      const result = await refuseFile(deps, file, "FILE_DAMAGED", {
        states: ["locked"],
        splitAttempt: file.splitAttempt,
      });
      return { result, waited };
    }

    // A fresh copy for this cut: the renderer client overwrites the one it is given at once, and
    // the caller's buffer stays for a second round after a bounded wait.
    const cut = await cutAndCommit(deps, names, file, {
      start: "locked",
      password: password.slice(),
    });
    if (cut !== "started-elsewhere") return { result: cut, waited };
  }
  return { result: fail("STORE_UNAVAILABLE", CUT_WAIT_REASON), waited };
}
