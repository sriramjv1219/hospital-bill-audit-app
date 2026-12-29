// The offline rules (family-ui code generation Step 46; NFR3.1, NFR3.2; BR7.8; NFR Req R-12;
// performance design section 8). The tab counts as offline when `navigator.onLine` is false, or when
// the last `api()` request failed with a network error and none has succeeded since. The `online`
// event and any successful answer clear it. While offline, `familyGo()` and `FamilyLink` hold every
// move between addresses and the provider shows the offline message instead; moves within one
// screen keep working. The module holds two flags and one function, never bill data.
//
// `api()` itself refuses to send only while `navigator.onLine` is false, so the return check, the
// idle status reads and keep-alive still try again once the browser reports a connection; a tab
// whose last request failed on the network sends its next request as usual and clears the state as
// soon as one succeeds. The browser's own Back and Forward while offline are the recorded limit
// (R-12 c): the router's own move is not ours to hold.

/** What `navigator` the rule reads (tests give their own). */
export interface OnlineSource {
  readonly onLine: boolean;
}

/** The outcome of one `api()` request, as the offline rule needs it. */
export type RequestOutcome = "answered" | "network";

let lastRequestFailed = false;
let onHeldMove: (() => void) | undefined;
const watchers = new Set<() => void>();

function browserNavigator(): OnlineSource | undefined {
  return typeof navigator === "undefined" ? undefined : navigator;
}

function changed(before: boolean): void {
  if (before !== isOffline()) for (const watch of [...watchers]) watch();
}

/** True while the tab is offline (either rule). */
export function isOffline(source: OnlineSource | undefined = browserNavigator()): boolean {
  return source?.onLine === false || lastRequestFailed;
}

/**
 * Records one request's outcome: a network failure sets the state; any answer from the server
 * (success or an error answer) clears it, because the connection worked.
 */
export function noteRequest(outcome: RequestOutcome): void {
  const before = isOffline();
  lastRequestFailed = outcome === "network";
  changed(before);
}

/** The `online` event: the browser has a connection again. */
export function noteOnline(): void {
  const before = isOffline();
  lastRequestFailed = false;
  changed(before);
}

/** Calls `watch` whenever the offline state changes. Returns the function that stops it. */
export function watchOffline(watch: () => void): () => void {
  watchers.add(watch);
  return () => {
    watchers.delete(watch);
  };
}

/** Sets what a held move does (the provider shows the offline message). Returns the remover. */
export function setHeldMoveHandler(handler: () => void): () => void {
  onHeldMove = handler;
  return () => {
    if (onHeldMove === handler) onHeldMove = undefined;
  };
}

/**
 * True when a move between addresses must be held: the tab is offline. The held-move handler is
 * called so the screen shows why nothing happened.
 */
export function holdMove(source?: OnlineSource): boolean {
  if (!isOffline(source ?? browserNavigator())) return false;
  onHeldMove?.();
  return true;
}

/** Clears the module state: once per document load (the provider) and between tests. */
export function resetOffline(): void {
  lastRequestFailed = false;
  onHeldMove = undefined;
  watchers.clear();
}
