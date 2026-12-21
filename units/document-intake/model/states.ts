// The upload states of a file and the transitions allowed between them (functional-spec.md
// section 6; code-generation Step 5). Pure: no I/O.
import "@/units/document-intake/boundary";
import type { UploadState } from "@/units/document-intake/model/records";

/**
 * Every allowed transition, as drawn in functional-spec.md section 6, plus the reverts of
 * reliability-design section 3 step 9 (R-13, R-04): a cut that could not start or whose commit was
 * lost puts the file back where it was before the cut, `receiving` for a completion and `locked`
 * for an unlock. `splitting --> receiving` is also the sweep's restart of a stuck cut (BR9.4).
 */
export const TRANSITIONS: Readonly<Record<UploadState, readonly UploadState[]>> = {
  announced: ["receiving", "refused", "removed"],
  receiving: ["receiving", "announced", "splitting", "removed"],
  splitting: ["locked", "complete", "refused", "receiving"],
  locked: ["splitting", "removed"],
  complete: ["released", "refused", "removed"],
  refused: ["removed"],
  released: ["removed"],
  removed: [],
};

/** True when `from` may move to `to`. */
export function canTransition(from: UploadState, to: UploadState): boolean {
  return TRANSITIONS[from].includes(to);
}

/** The states in which a file holds no stored bytes (functional-spec.md section 6). */
export const STATES_WITHOUT_BYTES: readonly UploadState[] = ["refused", "removed", "released"];

/** The states in which chunks are accepted (BR3.2). */
export const RECEIVING_STATES: readonly UploadState[] = ["announced", "receiving"];
