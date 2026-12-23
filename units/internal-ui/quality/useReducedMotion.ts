"use client";

import { useSyncExternalStore } from "react";

/*
 * Whether the person asked for reduced motion (internal-ui AC7.8.8; BR5.3; code-generation Step
 * 41): the charts are drawn without animation when it is on. The server render answers `true`, so
 * nothing animates before the browser has said otherwise.
 */
export const REDUCE_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const query = window.matchMedia(REDUCE_MOTION_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function current(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
  return window.matchMedia(REDUCE_MOTION_QUERY).matches;
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, current, () => true);
}
