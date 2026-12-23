import type { ReactNode } from "react";
import type { PageStaff } from "@/units/internal-ui/access/guardDecision";
import { AreaNav } from "@/units/internal-ui/shell/AreaNav";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import { SignOutButton } from "@/units/internal-ui/shell/SignOutButton";
import { MAIN_ID, SkipLink } from "@/units/internal-ui/shell/SkipLink";
import { t } from "@/text/catalogue";

/*
 * The internal pages' shell (internal-ui W1 step 7; security-design sections 3 and 17; code-
 * generation Step 17), drawn by each page from its own guard answer: the skip link, the header with
 * the staff member's name and Sign out, the area navigation, and a wide main area (desktop first).
 * With no staff member (the fail-closed, No access and Not found pages) it draws no navigation.
 */
export function InternalShell({
  staff,
  currentPath,
  children,
}: {
  readonly staff?: PageStaff;
  readonly currentPath?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-h-full flex-1 flex-col">
      <SkipLink />
      <header className="flex flex-wrap items-center justify-between gap-3 bg-background px-6 py-3 shadow-sm">
        <InternalLink href="/internal" prefetch className="text-lg font-semibold text-foreground">
          {t("internal.title")}
        </InternalLink>
        {staff ? (
          <div className="flex items-center gap-3">
            <p className="text-sm text-muted-foreground">
              {t("internal.signed-in-as")} <span className="font-medium">{staff.displayName}</span>
            </p>
            <SignOutButton />
          </div>
        ) : null}
      </header>
      <div className="mx-auto flex w-full max-w-7xl flex-1 gap-8 px-6 py-6">
        {staff ? (
          <aside className="w-56 shrink-0">
            <AreaNav roles={staff.roles} {...(currentPath ? { currentPath } : {})} />
          </aside>
        ) : null}
        <main id={MAIN_ID} tabIndex={-1} className="flex min-w-0 flex-1 flex-col gap-4">
          {children}
        </main>
      </div>
    </div>
  );
}
