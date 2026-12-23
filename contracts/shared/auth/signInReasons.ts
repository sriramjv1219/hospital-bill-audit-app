/*
 * The closed list of reasons a failed staff sign-in callback sends back to the sign-in page
 * (internal-ui W2 step 2, AC10.2.4; contract change note CN-IU11). The callback redirects to
 * `/internal/sign-in?reason=<code>` and never echoes provider text, tokens, emails or the incoming
 * address. `second-step` is for a known, active account that used only part of its sign-in method;
 * every other failure is `failed`, so the page never says which check failed. Browser-safe.
 */
export const SIGN_IN_FAILURE_REASONS = ["failed", "second-step"] as const;

/** One reason of the closed list. */
export type SignInFailureReason = (typeof SIGN_IN_FAILURE_REASONS)[number];

/** The internal sign-in page. */
export const SIGN_IN_PAGE_PATH = "/internal/sign-in";

/** The query field that carries the reason. */
export const SIGN_IN_REASON_FIELD = "reason";

/** The address a failed callback redirects to: the sign-in page with one listed reason. */
export function signInFailureLocation(reason: SignInFailureReason): string {
  return `${SIGN_IN_PAGE_PATH}?${SIGN_IN_REASON_FIELD}=${reason}`;
}

/** A query value as a listed reason; anything else is no reason. */
export function signInReasonOf(value: unknown): SignInFailureReason | undefined {
  return typeof value === "string" && (SIGN_IN_FAILURE_REASONS as readonly string[]).includes(value)
    ? (value as SignInFailureReason)
    : undefined;
}
