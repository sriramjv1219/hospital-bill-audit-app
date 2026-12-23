import { t } from "@/text/catalogue";

/* The skip link (internal-ui W1 step 7; WCAG 2.4.1): first in the page, shown when focused. */
export const MAIN_ID = "internal-main";

export function SkipLink() {
  return (
    <a
      href={`#${MAIN_ID}`}
      className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-background focus:p-3"
    >
      {t("internal.skip-link")}
    </a>
  );
}
