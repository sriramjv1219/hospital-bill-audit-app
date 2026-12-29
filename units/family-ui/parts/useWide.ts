"use client";
// The one layout breakpoint (frontend-components section 7): true from 1024 CSS px. It starts false
// (the phone layout) until the browser has answered the media query, and follows later changes.
import { useEffect, useState } from "react";

/** The media query of the desktop layout. */
export const WIDE_QUERY = "(min-width: 1024px)";

/** True when the window is at least 1024 CSS px wide. */
export function isWideNow(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(WIDE_QUERY).matches
    : false;
}

/** The desktop layout flag, kept in step with the media query. */
export function useWide(): boolean {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(WIDE_QUERY);
    const update = () => setWide(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  return wide;
}
