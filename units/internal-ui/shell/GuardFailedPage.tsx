"use client";

import { Button } from "@/components/ui/button";
import { t } from "@/text/catalogue";

/*
 * The fail-closed page (internal-ui W1 step 5; BR1.1; code-generation Step 14): the session could
 * not be checked, so no data is shown and there is no redirect (no sign-in loop). "Try again"
 * reloads the page. An App Router page cannot set 503, so it answers 200 (Infrastructure Design
 * R-06); the shell around it has no navigation.
 */
export function GuardFailedPage({
  reload = () => window.location.reload(),
}: {
  readonly reload?: () => void;
}) {
  return (
    <section data-testid="guard-failed" className="flex flex-col gap-3">
      <h1 className="text-2xl font-semibold">{t("internal.guard-failed.heading")}</h1>
      <p role="alert">{t("internal.guard-failed.body")}</p>
      <div>
        <Button onClick={reload}>{t("internal.try-again")}</Button>
      </div>
    </section>
  );
}
