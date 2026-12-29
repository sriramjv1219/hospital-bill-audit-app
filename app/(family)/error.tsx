"use client";
// The family error boundary (NFR7.7; security design section 15; code-generation Step 18): the
// catalogue's "Something went wrong. Your documents are still here." with "Try again", which
// re-fetches and re-renders the segment. The error is neither printed nor sent anywhere: its
// message or digest could name what failed, and no error-reporting client exists.
import { Button } from "@/components/ui/button";
import { t } from "@/text/catalogue";

export default function FamilyError({
  retry,
}: {
  readonly error: unknown;
  readonly retry: () => void;
}) {
  return (
    <div role="alert" className="alert-error mt-4" data-testid="family-error">
      <p>{t("family.common.something-wrong")}</p>
      <Button
        variant="secondary"
        className="mt-2"
        onClick={() => retry()}
        data-testid="family-error-try-again"
      >
        {t("family.common.try-again")}
      </Button>
    </div>
  );
}
