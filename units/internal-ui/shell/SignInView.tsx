import { signInReasonOf, type SignInFailureReason } from "@/contracts/shared/auth/signInReasons";
import { safeReturnTo } from "@/units/internal-ui/access/pageRoles";
import { t } from "@/text/catalogue";

/*
 * The sign-in page's content (internal-ui W2, I1; AC10.2.4; code-generation Step 14): the heading,
 * one button to `auth/sign-in` with a checked `returnTo`, and the logging line. A failed sign-in
 * shows the generic text and never says which part failed; a half-used method shows the
 * second-step text. No cognitive test (WCAG 3.3.8). The button is a link: sign-in is a page
 * navigation, never a call from script (security-design section 4).
 */
export type SignInProblem = SignInFailureReason | undefined;

/**
 * The `?reason=` value a failed callback sent (CN-IU11) as a problem: a listed reason as itself, any
 * other non-empty value as the generic `failed` (the value itself is never drawn), none as none.
 */
export function signInProblemOf(value: string | string[] | undefined): SignInProblem {
  const v = Array.isArray(value) ? value[0] : value;
  if (v === undefined || v === "") return undefined;
  return signInReasonOf(v) ?? "failed";
}

/** The provider start address for a return path (checked here and again by rules-access). */
export function signInStart(returnTo: string | undefined): string {
  return `/internal/api/auth/sign-in?returnTo=${encodeURIComponent(safeReturnTo(returnTo))}`;
}

export function SignInView({
  returnTo,
  problem,
}: {
  readonly returnTo: string | undefined;
  readonly problem: SignInProblem;
}) {
  return (
    <section data-testid="sign-in" className="mx-auto flex w-full max-w-md flex-col gap-4">
      <h1 className="text-2xl font-semibold">{t("internal.sign-in.heading")}</h1>
      {problem ? (
        <p role="alert" className="rounded-lg border-2 border-destructive bg-destructive-tint p-3">
          {problem === "second-step"
            ? t("internal.sign-in.second-step")
            : t("internal.sign-in.failed")}
        </p>
      ) : null}
      <p>
        {/* A navigation to the provider start, not a Link: the route answers a redirect. */}
        <a
          href={signInStart(returnTo)}
          className="inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-4 py-2.5 font-semibold text-primary-foreground"
        >
          {t("internal.sign-in.button")}
        </a>
      </p>
      <p className="text-sm text-muted-foreground">{t("internal.sign-in.logged")}</p>
    </section>
  );
}
