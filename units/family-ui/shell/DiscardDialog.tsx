"use client";
// "Discard everything" (family-ui code generation Step 42; W25; US7.1; BR12.1 to BR12.3, BR2.10;
// S24; AC7.1.4, AC7.1.5). The dialog asks the one question; with an unsaved full report it says
// the report can't be retrieved and offers "Download first" (or "Save or share first" on a phone)
// before the destructive action; with a saved one it adds that the saved copy stays on the
// device. Focus starts on Cancel, Escape cancels (BR10.3). The confirm action is a plain button,
// so the dialog stays open while `DELETE /session` is answered; then the tab posts "ended" to the
// other tabs and ends with the Discarded view (`deleted` false: "being deleted"). On a failure
// nothing is posted and the dialog shows the error. Nothing is sent on the family's behalf.
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, type ButtonVariant } from "@/components/ui/button";
import { t } from "@/text/catalogue";
import { api } from "@/units/family-ui/api/api";
import { isEndedResponse } from "@/units/family-ui/api/guards";
import { useJourney } from "@/units/family-ui/journey/JourneyProvider";
import { discardState } from "@/units/family-ui/journey/selectors";
import { AlertBox } from "@/units/family-ui/parts/AlertBox";
import type { LoadPdf } from "@/units/family-ui/pdf/SaveFlow";
import { SaveBar } from "@/units/family-ui/pdf/SaveBar";

/** The props of the dialog. */
export interface DiscardDialogProps {
  readonly open: boolean;
  readonly onCancel: () => void;
  readonly testId?: string;
  /** For tests: the PDF module loader of the "Download first" action. */
  readonly loadPdf?: LoadPdf;
}

/** The Discard dialog. */
export function DiscardDialog({
  open,
  onCancel,
  testId = "discard-dialog",
  loadPdf,
}: DiscardDialogProps) {
  const { state, endByFamily } = useJourney();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const kind = discardState(state);

  async function discard() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    let deleted: boolean;
    try {
      deleted = (await api("DELETE", "/api/session", { guard: isEndedResponse })).value.deleted;
    } catch {
      setBusy(false);
      return setFailed(true);
    }
    endByFamily(deleted ? "discarded" : "discarded-deleting");
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (next || busy) return;
        setFailed(false);
        onCancel();
      }}
    >
      <AlertDialogContent data-testid={testId} data-state-kind={kind}>
        <AlertDialogTitle>{t("family.shell.discard")}</AlertDialogTitle>
        <AlertDialogDescription data-testid={`${testId}-text`}>
          {t(
            kind === "unsaved"
              ? "family.session.discard-unsaved"
              : "family.session.discard-question",
          )}
        </AlertDialogDescription>
        {kind === "saved" ? (
          <p className="mt-2" data-testid={`${testId}-saved`}>
            {t("family.session.discard-saved")}
          </p>
        ) : null}
        {kind === "unsaved" ? (
          <SaveBar
            testIdPrefix={`${testId}-save`}
            variant="reminder"
            {...(loadPdf ? { loadPdf } : {})}
          />
        ) : null}
        {failed ? (
          <AlertBox
            tone="error"
            text={t("family.common.something-wrong")}
            testId={`${testId}-failed`}
          />
        ) : null}
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <AlertDialogCancel data-testid={`${testId}-cancel`} disabled={busy}>
            {t("family.common.cancel")}
          </AlertDialogCancel>
          <Button
            variant="destructive"
            onClick={() => void discard()}
            aria-disabled={busy ? true : undefined}
            data-testid={`${testId}-confirm`}
          >
            {t("family.session.discard-confirm")}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The props of the Discard button. */
export interface DiscardButtonProps {
  readonly testId: string;
  readonly variant?: ButtonVariant;
  readonly className?: string;
  readonly loadPdf?: LoadPdf;
}

/** "Discard everything" and its dialog (the header's, the report's and the long wait's). */
export function DiscardButton({
  testId,
  variant = "secondary",
  className,
  loadPdf,
}: DiscardButtonProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant={variant}
        onClick={() => setOpen(true)}
        data-testid={testId}
        {...(className ? { className } : {})}
      >
        {t("family.shell.discard")}
      </Button>
      <DiscardDialog
        open={open}
        onCancel={() => setOpen(false)}
        testId={`${testId}-dialog`}
        {...(loadPdf ? { loadPdf } : {})}
      />
    </>
  );
}
