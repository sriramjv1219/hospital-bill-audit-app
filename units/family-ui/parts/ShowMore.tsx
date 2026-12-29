"use client";
// A disclosure (frontend-components section 3): native details and summary. With no `summary`
// given, it reads "More detail" closed and "Less detail" open.
import { useState, type ReactNode } from "react";
import { t } from "@/text/catalogue";

/** The props of a disclosure. */
export interface ShowMoreProps {
  readonly summary?: string;
  readonly children: ReactNode;
  readonly testId?: string;
  readonly onOpen?: () => void;
}

/** A native disclosure, closed at first. */
export function ShowMore({ summary, children, testId, onOpen }: ShowMoreProps) {
  const [open, setOpen] = useState(false);
  const label = summary ?? t(open ? "family.common.show-less" : "family.common.show-more");
  return (
    <details
      className="mt-4"
      data-testid={testId}
      onToggle={(e) => {
        const isOpen = (e.currentTarget as HTMLDetailsElement).open;
        setOpen(isOpen);
        if (isOpen) onOpen?.();
      }}
    >
      <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-primary">
        {label}
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}
