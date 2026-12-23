"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { CallFailure, CallResult } from "@/units/internal-ui/api/ApiClient";
import { ErrorSummary } from "@/units/internal-ui/parts/ErrorSummary";
import { StepUpPrompt } from "@/units/internal-ui/parts/StepUpPrompt";
import { t } from "@/text/catalogue";

/*
 * One staff action (internal-ui W3, W4; BR2.1, BR6.2; code-generation Step 17): idle, then sending,
 * then done or refused. While sending the button is disabled and says "Sending…", so a double press
 * sends once. A refusal returns to editing with the catalogue text; STEP_UP_REQUIRED shows the
 * step-up prompt; NOT_SIGNED_IN hands the session end to the page. The form stays as typed.
 */
export type ActionState =
  | { readonly kind: "idle" }
  | { readonly kind: "sending" }
  | { readonly kind: "done" }
  | { readonly kind: "refused"; readonly error: CallFailure };

export function ActionPanel({
  label,
  run,
  onDone,
  onStepUp,
  onSessionEnded,
  disabled = false,
  disabledReason,
  doneText,
  notice,
  variant = "primary",
  testId = "action-panel",
  beforeSend,
  onRefused,
  refusalText,
  children,
}: {
  readonly label: string;
  readonly run: () => Promise<CallResult>;
  readonly onDone?: (answer: CallResult & { ok: true }) => void;
  readonly onStepUp: (address: string | undefined) => void;
  readonly onSessionEnded: () => void;
  readonly disabled?: boolean;
  /** Said next to a disabled button, in text (frontend-components section 7). */
  readonly disabledReason?: string;
  readonly doneText?: string | ((answer: CallResult & { ok: true }) => string);
  /** A line above the button, such as "Confirmed. Press the button again to finish." */
  readonly notice?: string;
  readonly variant?: "primary" | "destructive" | "secondary";
  readonly testId?: string;
  /** Checks the inputs first; `false` sends nothing (the page shows its own field errors). */
  readonly beforeSend?: () => boolean;
  /** Told of every refusal, so a page can mark the fields its problems name. */
  readonly onRefused?: (error: CallFailure) => void;
  /** The page's own words for a refusal whose catalogue text would mislead here. */
  readonly refusalText?: (error: CallFailure) => string | undefined;
  readonly children?: ReactNode;
}) {
  const [doneLine, setDoneLine] = useState<string | undefined>(undefined);
  const [state, setState] = useState<ActionState>({ kind: "idle" });
  const sending = state.kind === "sending";

  const press = async () => {
    if (sending) return;
    if (beforeSend && !beforeSend()) return;
    setState({ kind: "sending" });
    const answer = await run();
    if (answer.ok) {
      setState({ kind: "done" });
      setDoneLine(typeof doneText === "function" ? doneText(answer) : doneText);
      onDone?.(answer);
      return;
    }
    if (answer.kind === "session-ended") {
      setState({ kind: "idle" });
      onSessionEnded();
      return;
    }
    onRefused?.(answer);
    setState({ kind: "refused", error: answer });
  };

  const refused = state.kind === "refused" ? state.error : undefined;
  return (
    <section className="flex flex-col gap-3" data-testid={testId} aria-busy={sending}>
      {children}
      {refused && refused.kind === "step-up" ? (
        <StepUpPrompt onConfirm={() => onStepUp(refused.stepUpAddress)} />
      ) : (
        <ErrorSummary error={refused} {...(refusalText ? { text: refusalText } : {})} />
      )}
      {notice && state.kind !== "done" ? (
        <p role="status" data-testid="action-notice">
          {notice}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button variant={variant} onClick={() => void press()} disabled={disabled || sending}>
          {sending ? t("internal.sending") : label}
        </Button>
        {disabled && disabledReason ? (
          <p className="text-sm" data-testid="action-disabled-reason">
            {disabledReason}
          </p>
        ) : null}
      </div>
      {state.kind === "done" && doneLine ? (
        <p role="status" data-testid="action-done">
          {doneLine}
        </p>
      ) : null}
    </section>
  );
}
