import { SIGN_IN_REASON_FIELD } from "@/contracts/shared/auth/signInReasons";
import { InternalShell } from "@/units/internal-ui/shell/InternalShell";
import { SignInView, signInProblemOf } from "@/units/internal-ui/shell/SignInView";

/*
 * `/internal/sign-in` (internal-ui W2, I1; code-generation Step 14): the only internal page without
 * a guard. It reads `returnTo` and `reason` (CN-IU11) from the address only; `returnTo` is checked against the
 * internal page list before it is used, and rules-access checks it again on the callback.
 */
export default async function SignInPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const returnTo = Array.isArray(query.returnTo) ? query.returnTo[0] : query.returnTo;
  return (
    <InternalShell>
      <SignInView returnTo={returnTo} problem={signInProblemOf(query[SIGN_IN_REASON_FIELD])} />
    </InternalShell>
  );
}
