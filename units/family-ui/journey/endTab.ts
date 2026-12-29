// Ending a tab (BR2.9, BR12.3; security design section 8): wipe every field, revoke the PDF object
// URLs, remove the leave prompt, stop every poll and timer, then a full document load. The full
// load also drops the pages Next.js keeps alive but hidden. Registries hold functions and URLs
// only, never bill data.

/** The ending views at `/` (W22, W24, W25). */
export type EndView = "ended" | "discarded" | "discarded-deleting" | "done" | "done-deleting";

const objectUrls = new Set<string>();
const stoppers = new Set<() => void>();
let leavePrompt: (() => void) | undefined;

/** Records a PDF object URL so an ending revokes it. Returns the URL. */
export function trackObjectUrl(url: string): string {
  objectUrls.add(url);
  return url;
}

/** Revokes one tracked object URL now (after a download). */
export function revokeObjectUrl(url: string): void {
  if (objectUrls.delete(url)) URL.revokeObjectURL(url);
}

/** Registers a poll or timer to stop at an ending. Returns the function that unregisters it. */
export function registerStopper(stop: () => void): () => void {
  stoppers.add(stop);
  return () => {
    stoppers.delete(stop);
  };
}

/** Registers the function that removes the browser's leave prompt (Step 43 sets it). */
export function setLeavePromptRemover(remove: (() => void) | undefined): void {
  leavePrompt = remove;
}

/** Where an ending loads: `/?end=<view>`, or `/` for a tab that knew no session. */
export function endTarget(view: EndView | undefined): string {
  return view === undefined ? "/" : `/?end=${view}`;
}

/** What `endTab` needs from the provider: the store wipe and the page load. */
export interface EndTabDeps {
  readonly wipe: () => void;
  readonly replace?: (target: string) => void;
}

/**
 * Ends the tab: wipes the store, revokes every tracked object URL, removes the leave prompt, stops
 * every registered poll and timer, then replaces the document with the ending view. `view`
 * undefined (a tab that knew no session, or the missed-message ending) loads `/`.
 */
export function endTab(view: EndView | undefined, deps: EndTabDeps): void {
  deps.wipe();
  for (const url of objectUrls) URL.revokeObjectURL(url);
  objectUrls.clear();
  leavePrompt?.();
  leavePrompt = undefined;
  for (const stop of [...stoppers]) stop();
  stoppers.clear();
  const replace = deps.replace ?? ((target: string) => window.location.replace(target));
  replace(endTarget(view));
}
