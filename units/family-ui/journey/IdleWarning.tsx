"use client";
// The idle warning (family-ui code generation Step 43; W23; US7.4 part; BR3.1 to BR3.7). An alert
// dialog that names the minutes left. "Keep going" and Escape both send `{"kind":"keep-going"}`
// (the parent does the call): both close the dialog, so `onOpenChange` is the one place it fires.
// It is drawn above the session cover (z-[60]), so the session clock stays visible and "Keep
// going" still works while the cover is up.
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { t, tf } from "@/text/catalogue";

/** The props of the warning. */
export interface IdleWarningProps {
  readonly open: boolean;
  /** Whole minutes left before the session ends (at least 1). */
  readonly minutes: number;
  readonly onKeepGoing: () => void;
}

/** The warning. */
export function IdleWarning({ open, minutes, onKeepGoing }: IdleWarningProps) {
  const text = tf("family.session.idle", { minutes: Math.max(1, minutes) });
  return (
    <AlertDialog open={open} onOpenChange={(next) => (next ? undefined : onKeepGoing())}>
      <AlertDialogContent className="z-[60]" data-testid="idle-warning">
        <AlertDialogTitle className="sr-only">{t("family.session.keep-going")}</AlertDialogTitle>
        <AlertDialogDescription className="mt-0 text-foreground" data-testid="idle-warning-text">
          {text}
        </AlertDialogDescription>
        <div className="mt-6 flex justify-end">
          <AlertDialogAction data-testid="idle-keep-going">
            {t("family.session.keep-going")}
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
