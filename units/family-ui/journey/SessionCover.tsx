"use client";
// The session cover (family-ui code generation Step 45; NFR8.5; BR1.5; security design section 9;
// NFR Design R-08). A full-screen "Checking your session…" layer, fixed in position so it adds no
// layout shift (NFR11.4), drawn by the provider while the screen beneath is `inert` and
// `aria-hidden`. After 5 s with no answer its text changes to "We can't check your session right
// now. Your work is kept." with "Try again". It shows no bill data and holds none. The idle
// warning is drawn above it (z-[60]), so the session clock stays visible.
import { Button } from "@/components/ui/button";
import { t } from "@/text/catalogue";
import type { CoverState } from "./returnCheck";

/** The props of the cover. */
export interface SessionCoverProps {
  /** "unanswered" shows the second text and "Try again"; anything else the first text. */
  readonly state: CoverState;
  readonly onTryAgain: () => void;
}

/** The cover. */
export function SessionCover({ state, onTryAgain }: SessionCoverProps) {
  const unanswered = state === "unanswered";
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-background px-6"
      data-testid="session-cover"
      data-state={unanswered ? "unanswered" : "checking"}
    >
      <div className="max-w-[28rem] text-center">
        <p role="status" className="text-lg" data-testid="session-cover-text">
          {t(unanswered ? "family.session.check-unanswered" : "family.session.checking")}
        </p>
        {unanswered ? (
          <Button className="mt-4" onClick={onTryAgain} data-testid="session-cover-try-again">
            {t("family.common.try-again")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
