import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { GeneratedLetter, LetterType } from "@/contracts/types/shapes";
import { readCurrent } from "@/units/findings-report/content/readCurrent";
import { buildLetter } from "@/units/findings-report/letters/letterGenerator";
import type { ReportStore } from "@/units/findings-report/store/reportStore";

/** What a letter request is (C11 `generateLetter`). */
export interface LetterRequest {
  readonly sessionId: SessionId;
  readonly letterType: LetterType;
  readonly audience?: { readonly patientDeceased: boolean };
}

/** Generates a letter from the served revision; returned, never stored (W6; ADR-007). */
export async function generateLetter(
  store: ReportStore,
  input: LetterRequest,
  now: () => string = () => new Date().toISOString(),
): Promise<Result<GeneratedLetter>> {
  const current = await readCurrent(store, input.sessionId);
  if (!current.ok) return current;
  return buildLetter({
    data: current.value.data,
    purpose: current.value.header.purpose,
    marks: current.value.marks,
    letterType: input.letterType,
    patientDeceased: input.audience?.patientDeceased ?? false,
    now: now(),
  });
}
