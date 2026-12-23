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
  doneText,
  children,
}: {
  readonly label: string;
  readonly run: () => Promise<CallResult>;
  readonly onDone?: (answer: CallResult & { ok: true }) => void;
  readonly onStepUp: (address: string | undefined) => void;
  readonly onSessionEnded: () => void;
  readonly disabled?: boolean;
  readonly doneText?: string;
  readonly children?: ReactNode;
}) {
  const [state, setState] = useState<ActionState>({ kind: "idle" });
  const sending = state.kind === "sending";

  const press = async () => {
    if (sending) return;
    setState({ kind: "sending" });
    const answer = await run();
    if (answer.ok) {
      setState({ kind: "done" });
      onDone?.(answer);
      return;
    }
    if (answer.kind === "session-ended") {
      setState({ kind: "idle" });
      onSessionEnded();
      return;
    }
    setState({ kind: "refused", error: answer });
  };

  const refused = state.kind === "refused" ? state.error : undefined;
  return (
    <section className="flex flex-col gap-3" data-testid="action-panel" aria-busy={sending}>
      {children}
      {refused && refused.kind === "step-up" ? (
        <StepUpPrompt onConfirm={() => onStepUp(refused.stepUpAddress)} />
      ) : (
        <ErrorSummary error={refused} />
      )}
      <div>
        <Button onClick={() => void press()} disabled={disabled || sending}>
          {sending ? t("internal.sending") : label}
        </Button>
      </div>
      {state.kind === "done" && doneText ? (
        <p role="status" data-testid="action-done">
          {doneText}
        </p>
      ) : null}
    </section>
  );
}
