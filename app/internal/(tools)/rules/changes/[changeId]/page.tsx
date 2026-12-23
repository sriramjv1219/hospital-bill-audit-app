import { guardPage } from "@/units/internal-ui/access/guardPage";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import { ChangePage } from "@/units/internal-ui/rules/ChangePage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/rules/changes/{changeId}` (internal-ui W7; I2; S7, S20; code-generation Step 24). */
const PATTERN = "/internal/rules/changes/{changeId}";

export default async function ChangeRoute({
  params,
}: {
  readonly params: Promise<{ changeId: string }>;
}) {
  const { changeId } = await params;
  const decision = await guardPage(PATTERN, { changeId });
  return (
    <GuardedPage decision={decision} currentPath="/internal/rules/changes">
      {(staff) => (
        <ChangePage
          changeId={changeId}
          pagePath={pathOf(PATTERN, { changeId })}
          roles={staff.roles}
          staffId={staff.staffId}
        />
      )}
    </GuardedPage>
  );
}
