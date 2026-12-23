import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import { t } from "@/text/catalogue";

/*
 * The No access page (internal-ui W1 step 6; BR1.2; code-generation Step 14): the reason in text and
 * no data. Shown for a page the session's roles do not meet, and for a page with no row.
 */
export function NoAccessPage() {
  return (
    <section data-testid="no-access" className="flex flex-col gap-3">
      <h1 className="text-2xl font-semibold">{t("internal.no-access.heading")}</h1>
      <p>{t("internal.no-access.body")}</p>
      <p>
        <InternalLink href="/internal" prefetch>
          {t("internal.back-home")}
        </InternalLink>
      </p>
    </section>
  );
}
