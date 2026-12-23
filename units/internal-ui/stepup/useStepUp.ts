"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  keepForStepUp,
  takeKept,
  type KeptAction,
  type KeptStorage,
} from "@/units/internal-ui/stepup/stepUpStore";

/*
 * The step-up round trip of one page (internal-ui W3 steps 3 to 5; BR2.2; code-generation Step 20).
 * `go` keeps the action's allowlisted fields and sends the browser to the provider through
 * `auth/step-up`, which returns to this page. Back on the page, `kept` answers those fields once:
 * they were deleted from storage when read. The server render answers none, and the browser's first
 * render reads them, so the form is never filled on the server.
 */

/** The step-up start address that comes back to `pagePath`. */
export function stepUpAddress(pagePath: string): string {
  return `/internal/api/auth/step-up?returnTo=${encodeURIComponent(pagePath)}`;
}

/**
 * The kept action of each page, read from storage once per page load: `takeKept` deletes the entry,
 * so React's repeated reads of the snapshot must all see the first answer.
 */
const taken = new Map<string, { readonly value: KeptAction | undefined }>();

/** Reads the kept action of `pagePath` once; later reads in this page load answer the same. */
export function takeKeptOnce(
  pagePath: string,
  options: { readonly now?: number; readonly storage?: KeptStorage } = {},
): KeptAction | undefined {
  const cached = taken.get(pagePath);
  if (cached) return cached.value;
  const value = takeKept(pagePath, options);
  taken.set(pagePath, { value });
  return value;
}

/** Forgets what `takeKeptOnce` read (a new page load; tests). */
export function forgetTaken(pagePath?: string): void {
  if (pagePath === undefined) taken.clear();
  else taken.delete(pagePath);
}

const noSubscription = () => () => undefined;

/** The page's step-up state: the fields kept for `action`, and `go` to leave for the provider. */
export function useStepUp(
  pagePath: string,
  action: string,
  navigate: (address: string) => void = (address) => window.location.assign(address),
): {
  readonly kept: Readonly<Record<string, string>> | undefined;
  readonly go: (fields: Readonly<Record<string, unknown>>) => void;
} {
  const snapshot = useSyncExternalStore(
    noSubscription,
    () => takeKeptOnce(pagePath),
    () => undefined,
  );
  const kept = snapshot && snapshot.action === action ? snapshot.fields : undefined;
  const go = useCallback(
    (fields: Readonly<Record<string, unknown>>) => {
      keepForStepUp(pagePath, action, fields);
      forgetTaken(pagePath);
      navigate(stepUpAddress(pagePath));
    },
    [pagePath, action, navigate],
  );
  return { kept, go };
}
