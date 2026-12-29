"use client";
// A panel over the page (frontend-components section 3): the shadcn dialog, drawn as a bottom
// sheet below 1024 px and centred from 1024 px. Used for the camera tips.
import type { ReactNode } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

/** The props of a sheet. */
export interface SheetPanelProps {
  readonly title: string;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly testId: string;
}

/** A dialog that traps focus, closes on Escape and returns focus to its opener. */
export function SheetPanel({ title, open, onClose, children, testId }: SheetPanelProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent
        aria-describedby={undefined}
        className="top-auto bottom-0 w-full max-w-none translate-y-0 rounded-b-none rounded-t-xl lg:top-1/2 lg:bottom-auto lg:w-[min(90vw,32rem)] lg:-translate-y-1/2 lg:rounded-xl"
        data-testid={testId}
      >
        <DialogTitle>{title}</DialogTitle>
        <div className="mt-4">{children}</div>
      </DialogContent>
    </Dialog>
  );
}
