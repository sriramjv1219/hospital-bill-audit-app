import type { ReactNode } from "react";
import { t } from "@/text/catalogue";

/*
 * The family pages' shell (internal-ui code-generation Step 12; R-14): the header and the main
 * column, moved here from the root layout so the internal tools under `app/internal/` get their own
 * shell. The route group `(family)` adds nothing to the address: `/`, `/upload`, `/progress` and
 * `/report` are unchanged.
 */
export default function FamilyLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="bg-background px-4 py-3 shadow-sm">
        <p className="mx-auto max-w-2xl text-lg font-semibold">{t("app.title")}</p>
        <p className="mx-auto max-w-2xl text-sm text-muted-foreground">{t("app.skeleton-note")}</p>
      </header>
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 py-6">
        {children}
      </main>
    </>
  );
}
