"use client";

import { Button } from "@/components/ui/button";
import type { DraftStatus as Status } from "@/units/internal-ui/labelling/draftSaver";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { t } from "@/text/catalogue";

/*
 * The draft status line (internal-ui frontend-components DraftStatus; W9 step 5; functional-spec
 * section 8 "Label draft states"; code-generation Step 35): "Draft saved <time>", "Saving…",
 * "Draft not saved" with "Try again", "Changed in another tab" with "Reload", "Too big to save".
 * It is a polite live region, so a save is announced without moving focus.
 */
export function DraftStatus({
  status,
  onRetry,
  onReload,
}: {
  readonly status: Status;
  readonly onRetry: () => void;
  readonly onReload: () => void;
}) {
  const line = (() => {
    switch (status.kind) {
      case "none":
        return <span>{t("internal.draft.none")}</span>;
      case "unsaved":
        return <span>{t("internal.draft.unsaved")}</span>;
      case "saving":
        return <span>{t("internal.draft.saving")}</span>;
      case "saved":
        return (
          <span>
            {t("internal.draft.saved")} <DateTime value={status.at} />
          </span>
        );
      case "failed":
        return (
          <>
            <span>{t("internal.draft.failed")}</span>
            <Button variant="secondary" onClick={onRetry}>
              {t("internal.try-again")}
            </Button>
          </>
        );
      case "stale":
        return (
          <>
            <span>{t("error.draft-stale")}</span>
            <Button variant="secondary" onClick={onReload}>
              {t("internal.draft.reload")}
            </Button>
          </>
        );
      case "too-large":
        return <span>{t("error.draft-too-large")}</span>;
      case "stopped":
        return (
          <span>
            {status.code === "LABELS_COMPLETE"
              ? t("internal.label.frozen")
              : t("internal.draft.gone")}
          </span>
        );
      case "ended":
        return <span>{t("internal.session-ended")}</span>;
    }
  })();
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-wrap items-center gap-3"
      data-testid="draft-status"
      data-state={status.kind}
    >
      {line}
    </div>
  );
}
