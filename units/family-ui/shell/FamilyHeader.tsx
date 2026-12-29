// The family header (frontend-components section 2): the app name, the Discard button slot (from
// M2 on, and on M1 with real progress; the button and its dialog come with W25) and the step
// indicator on M3 to M10.
import type { ReactNode } from "react";
import { t } from "@/text/catalogue";
import { ProgressSteps, type Step } from "@/units/family-ui/parts/ProgressSteps";

/** The props of the header. */
export interface FamilyHeaderProps {
  readonly step?: Step;
  /** The Discard button, when the screen offers it. */
  readonly discard?: ReactNode;
  /** The test-version line, shown until launch (`app.skeleton-note`). */
  readonly note?: string;
}

/** The header of every family screen. */
export function FamilyHeader({ step, discard, note }: FamilyHeaderProps) {
  return (
    <header className="border-b border-border-input/30 bg-background">
      <div className="mx-auto flex max-w-[1200px] items-center justify-between gap-4 px-4 py-3 lg:px-8">
        <span className="font-semibold" data-testid="shell-app-name">
          {t("app.title")}
        </span>
        {discard}
      </div>
      {note ? (
        <p
          className="mx-auto max-w-[1200px] px-4 pb-2 text-sm text-muted-foreground lg:px-8"
          data-testid="shell-note"
        >
          {note}
        </p>
      ) : null}
      {step ? (
        <div className="mx-auto max-w-[1200px] px-4 pb-3 lg:px-8">
          <ProgressSteps current={step} />
        </div>
      ) : null}
    </header>
  );
}
