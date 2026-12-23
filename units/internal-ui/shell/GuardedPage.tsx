import type { ReactNode } from "react";
import type { GuardDecision, PageStaff } from "@/units/internal-ui/access/guardDecision";
import { GuardFailedPage } from "@/units/internal-ui/shell/GuardFailedPage";
import { InternalShell } from "@/units/internal-ui/shell/InternalShell";
import { NoAccessPage } from "@/units/internal-ui/shell/NoAccessPage";

/*
 * Draws a page from its guard answer (internal-ui W1 steps 5 to 7; code-generation Steps 14 and 15):
 * the fail-closed page, the No access page, or the shell around the page's own content. A sign-in
 * answer never reaches here: `guardPage` has redirected already.
 */
export function GuardedPage({
  decision,
  currentPath,
  children,
}: {
  readonly decision: Exclude<GuardDecision, { kind: "sign-in" }>;
  readonly currentPath: string;
  readonly children: (staff: PageStaff) => ReactNode;
}) {
  if (decision.kind === "unavailable") {
    return (
      <InternalShell>
        <GuardFailedPage />
      </InternalShell>
    );
  }
  if (decision.kind === "no-access") {
    return (
      <InternalShell
        {...(decision.staff ? { staff: decision.staff } : {})}
        currentPath={currentPath}
      >
        <NoAccessPage />
      </InternalShell>
    );
  }
  return (
    <InternalShell staff={decision.staff} currentPath={currentPath}>
      {children(decision.staff)}
    </InternalShell>
  );
}
