import { signInAddress } from "@/units/internal-ui/access/guardDecision";
import { t } from "@/text/catalogue";

/*
 * Any `NOT_SIGNED_IN` answer, on every screen (internal-ui W2 step 5): the session has ended, with a
 * link to sign in again that returns to this page. Typed inputs are not kept.
 */
export function SessionEnded({ pagePath }: { readonly pagePath: string }) {
  return (
    <div role="alert" data-testid="session-ended" className="flex flex-col gap-2">
      <p>{t("internal.session-ended")}</p>
      <p>
        <a
          href={signInAddress(pagePath)}
          className="inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4"
        >
          {t("internal.sign-in-again")}
        </a>
      </p>
    </div>
  );
}
