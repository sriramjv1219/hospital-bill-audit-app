"use client";
// The leave guard (family-ui code generation Step 43; W23; US7.1; BR7.6; AC7.1.2, AC7.1.3). While
// a full report is shown and not saved at its current revision, every family address asks the
// browser for its own leave prompt (`beforeunload`). The prompt is removed when the report is
// saved, and before every ending (`endTab` calls the remover it registers), so Discard, Finish and
// "Start a new check" never ask twice. The browser draws its own wording; we add none.
import { useEffect } from "react";
import { setLeavePromptRemover } from "./endTab";

/** Asks for the browser's leave prompt. */
export function askBeforeLeaving(event: BeforeUnloadEvent): void {
  event.preventDefault();
  // Older browsers need a value set; the text itself is never shown.
  event.returnValue = "";
}

/** The props of the guard. */
export interface LeaveGuardProps {
  /** True while a full report is unsaved or out of date (`reportUnsaved`). */
  readonly active: boolean;
}

/** Adds the leave prompt while `active`; draws nothing. */
export function LeaveGuard({ active }: LeaveGuardProps) {
  useEffect(() => {
    if (!active) return;
    window.addEventListener("beforeunload", askBeforeLeaving);
    const remove = () => window.removeEventListener("beforeunload", askBeforeLeaving);
    setLeavePromptRemover(remove);
    return () => {
      remove();
      setLeavePromptRemover(undefined);
    };
  }, [active]);
  return null;
}
