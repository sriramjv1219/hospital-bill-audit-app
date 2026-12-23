import { guardPage } from "@/units/internal-ui/access/guardPage";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import { PromotePage } from "@/units/internal-ui/quality/PromotePage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/quality/promote/{checkId}` (internal-ui W17; I3; S10, S11; code-generation Step 27). */
const PATTERN = "/internal/quality/promote/{checkId}";

export default async function PromoteRoute({
  params,
}: {
  readonly params: Promise<{ checkId: string }>;
}) {
  const { checkId } = await params;
  const decision = await guardPage(PATTERN, { checkId });
  return (
    <GuardedPage decision={decision} currentPath="/internal/quality/promotions">
      {(staff) => (
        <PromotePage
          checkId={checkId}
          pagePath={pathOf(PATTERN, { checkId })}
          roles={staff.roles}
        />
      )}
    </GuardedPage>
  );
}
