// Selectors over the family store (frontend-components section 2; security design section 10).
import type { JourneyState } from "./store";

/**
 * True when the tab holds check data (security design section 10): any upload row with a server
 * file ID, a job, the case or lines, a report or its previous revision, the dispute pack, a
 * letter, or a recorded file ID. A tab with only flags (notice, consent answered, camera tips)
 * holds none, so it never posts "check-session" and never runs the missed-message check.
 */
export function hasCheckData(state: JourneyState): boolean {
  return (
    state.uploads.files.some((f) => f.fileId !== undefined) ||
    state.job !== undefined ||
    state.caseView !== undefined ||
    state.linesView !== undefined ||
    state.report !== undefined ||
    state.previous !== undefined ||
    state.disputePack !== undefined ||
    Object.keys(state.letters).length > 0 ||
    state.checkFileIds.length > 0
  );
}

/** True when the shown full report has not been saved at its current revision (BR7.5, BR7.6). */
export function reportUnsaved(state: JourneyState): boolean {
  if (!state.report || state.report.purpose !== "full") return false;
  return state.save.savedRevision !== state.report.revision;
}

/** The Discard dialog's state (W25 step 1). */
export function discardState(state: JourneyState): "none" | "unsaved" | "saved" {
  if (!state.report || state.report.purpose !== "full") return "none";
  return reportUnsaved(state) ? "unsaved" : "saved";
}

/** True once a full report is shown (adding mode, the leave prompt). */
export function hasFullReport(state: JourneyState): boolean {
  return state.report?.purpose === "full";
}
