import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import { t } from "@/text/catalogue";

/* The Not found text (internal-ui W1; code-generation Step 14): no data, a link back home. */
export function NotFoundView() {
  return (
    <section data-testid="not-found" className="flex flex-col gap-3">
      <h1 className="text-2xl font-semibold">{t("internal.not-found.heading")}</h1>
      <p>{t("internal.not-found.body")}</p>
      <p>
        <InternalLink href="/internal" prefetch>
          {t("internal.back-home")}
        </InternalLink>
      </p>
    </section>
  );
}
