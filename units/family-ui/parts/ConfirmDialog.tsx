"use client";
// A question that needs an answer (frontend-components section 3): "Start a new check", lines
// left unconfirmed, the exit reminders. Built on the shadcn alert dialog: focus starts on Cancel,
// Escape cancels, focus returns to the opener (BR10.3).
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/** The props of a confirmation. */
export interface ConfirmDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly text: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly destructive?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  readonly testId: string;
  /**
   * Where focus goes when the dialog closes, in place of its opener (M5 "Look now" focuses the
   * first held line). Undefined keeps the default: focus returns to the opener.
   */
  readonly focusOnClose?: () => HTMLElement | null;
}

/** A confirmation with one action and Cancel. */
export function ConfirmDialog(props: ConfirmDialogProps) {
  const {
    open,
    title,
    text,
    confirmLabel,
    cancelLabel,
    destructive,
    onConfirm,
    onCancel,
    testId,
    focusOnClose,
  } = props;
  return (
    <AlertDialog open={open} onOpenChange={(next) => (next ? undefined : onCancel())}>
      <AlertDialogContent
        data-testid={testId}
        onCloseAutoFocus={(event) => {
          const target = focusOnClose?.();
          if (!target) return;
          event.preventDefault();
          target.focus();
        }}
      >
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{text}</AlertDialogDescription>
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <AlertDialogCancel data-testid={`${testId}-cancel`}>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction
            destructive={destructive}
            onClick={onConfirm}
            data-testid={`${testId}-confirm`}
          >
            {confirmLabel}
          </AlertDialogAction>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
