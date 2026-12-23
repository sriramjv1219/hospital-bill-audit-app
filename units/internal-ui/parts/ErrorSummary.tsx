"use client";

import { useEffect, useRef } from "react";
import type { CallFailure } from "@/units/internal-ui/api/ApiClient";
import { problemReasonText } from "@/units/internal-ui/library/problems";
import { errorText, t } from "@/text/catalogue";

/*
 * The error summary of a refused or failed call (internal-ui W4; BR6.2; WCAG 3.3.1; code-generation
 * Step 17). It shows the catalogue text for the answer's code, never the server's reason; the
 * problems the API listed, by field, with a fixed word for their reason; "Wait a minute, then try again." on a 429; and "Your role
 * can't do this." on ROLE_DENIED. It is an alert, and takes focus when it appears.
 */
export function messageFor(error: Pick<CallFailure, "code">): string {
  if (error.code === "ROLE_DENIED") return t("internal.role-denied");
  if (error.code === "NETWORK" || error.code === "TIMEOUT") return errorText("STORE_UNAVAILABLE");
  if (error.code === "PAUSED") return errorText("RATE_LIMITED");
  return errorText(error.code);
}

export function ErrorSummary({
  error,
  focus = true,
  text,
}: {
  readonly error: CallFailure | undefined;
  readonly focus?: boolean;
  /** The page's own words for this refusal, in place of the code's catalogue text. */
  readonly text?: (error: CallFailure) => string | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error && focus) ref.current?.focus();
  }, [error, focus]);
  if (!error) return null;
  const limited = error.code === "RATE_LIMITED" || error.code === "PAUSED";
  const problems = (error.problems ?? []).filter(
    (p): p is { field?: string; key?: string; reason?: string } =>
      typeof p === "object" && p !== null,
  );
  return (
    <div
      ref={ref}
      role="alert"
      tabIndex={-1}
      data-testid="error-summary"
      className="rounded-lg border-2 border-destructive bg-destructive-tint p-4"
    >
      <h2 className="font-semibold">{t("internal.error-summary")}</h2>
      <p>{text?.(error) ?? messageFor(error)}</p>
      {limited ? <p>{t("internal.rate-limited-wait")}</p> : null}
      {problems.length > 0 ? (
        <ul className="mt-2 list-disc pl-5">
          {problems.slice(0, 50).map((p, i) => (
            <li key={i}>
              {[p.key, p.field].filter(Boolean).join(" · ")}
              {p.reason ? `: ${problemReasonText(p.reason)}` : ""}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
