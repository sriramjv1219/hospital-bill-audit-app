"use client";
// The back-forward restore guard (family-ui code generation Step 43; NFR8.5; BR1.5; security design
// section 9; S23). The store was wiped on `pagehide`, so a page restored from the back-forward
// cache holds no bill data. On `pageshow` with `persisted` it shows only "Checking your session…"
// (the session cover), then reads `GET /session/status`: a 200 reloads the page, so its data is
// read again from the current session and the file-ID rebuild of Infrastructure Design R-07 step 1
// runs as on any load; a 401 applies BR1.4; no answer keeps the cover with "Try again".
import { useEffect, useRef, useState } from "react";
import { api } from "@/units/family-ui/api/api";
import { isFamilyError } from "@/units/family-ui/api/errors";
import { isIdleStatus } from "@/units/family-ui/api/guards";
import { SessionCover } from "./SessionCover";

/** The props of the guard. */
export interface RestoreGuardProps {
  /** A 401: BR1.4 (the provider's ending with its posting rule). */
  readonly onEnded: () => void;
  /** The reload (tests give their own; the default is `location.reload`). */
  readonly reload?: () => void;
  /** Told when the cover goes up and down, so the provider makes the screen `inert`. */
  readonly onActive?: (active: boolean) => void;
}

/** What the guard is showing. */
type Restore = "idle" | "checking" | "unanswered";

/** Shows the cover after a back-forward restore until the session answers. */
export function RestoreGuard({ onEnded, reload, onActive }: RestoreGuardProps) {
  const [restore, setRestore] = useState<Restore>("idle");
  const deps = useRef({ onEnded, reload, onActive });
  useEffect(() => {
    deps.current = { onEnded, reload, onActive };
  }, [onEnded, reload, onActive]);
  useEffect(() => {
    deps.current.onActive?.(restore !== "idle");
  }, [restore]);

  const check = useRef(async () => {
    setRestore("checking");
    try {
      await api("GET", "/api/session/status", { guard: isIdleStatus, quiet401: true });
    } catch (error) {
      if (isFamilyError(error) && error.code === "SESSION_INVALID") return deps.current.onEnded();
      return setRestore("unanswered");
    }
    (deps.current.reload ?? (() => window.location.reload()))();
  });

  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) void check.current();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  if (restore === "idle") return null;
  return (
    <SessionCover
      state={restore === "unanswered" ? "unanswered" : "checking"}
      onTryAgain={() => void check.current()}
    />
  );
}
