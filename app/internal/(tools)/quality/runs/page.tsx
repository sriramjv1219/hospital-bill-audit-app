import { guardPage } from "@/units/internal-ui/access/guardPage";
import { RunListPage } from "@/units/internal-ui/quality/RunListPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/quality/runs` (internal-ui W16; code-generation Step 26): ops and domain admins. */
const PATTERN = "/internal/quality/runs";

export default async function RunsRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {(staff) => <RunListPage roles={staff.roles} />}
    </GuardedPage>
  );
}
