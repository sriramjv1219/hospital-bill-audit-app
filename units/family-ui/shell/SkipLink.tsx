// "Skip to content" (BR10.2): the first focus stop on every family screen, shown when focused.
import { t } from "@/text/catalogue";

/** The skip link to `<main id="content">`. */
export function SkipLink() {
  return (
    <a
      href="#content"
      className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-background focus:px-4 focus:py-3"
      data-testid="shell-skip-link"
    >
      {t("family.shell.skip-link")}
    </a>
  );
}
