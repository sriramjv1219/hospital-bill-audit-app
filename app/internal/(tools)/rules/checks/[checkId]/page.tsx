import { guardPage } from "@/units/internal-ui/access/guardPage";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import { CheckPage } from "@/units/internal-ui/rules/CheckPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/rules/checks/{checkId}` (internal-ui W5; S1, S2; code-generation Step 20). */
const PATTERN = "/internal/rules/checks/{checkId}";

export default async function CheckDetailPage({
  params,
}: {
  readonly params: Promise<{ checkId: string }>;
}) {
  const { checkId } = await params;
  const decision = await guardPage(PATTERN, { checkId });
  return (
    <GuardedPage decision={decision} currentPath="/internal/rules/checks">
      {(staff) => (
        <CheckPage checkId={checkId} pagePath={pathOf(PATTERN, { checkId })} roles={staff.roles} />
      )}
    </GuardedPage>
  );
}
