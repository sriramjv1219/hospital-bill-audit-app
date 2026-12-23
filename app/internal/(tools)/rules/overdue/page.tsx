import { guardPage } from "@/units/internal-ui/access/guardPage";
import { OverduePage } from "@/units/internal-ui/rules/OverduePage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/rules/overdue` (internal-ui W8; code-generation Step 25): ops and domain admins. */
const PATTERN = "/internal/rules/overdue";

export default async function OverdueRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {() => <OverduePage />}
    </GuardedPage>
  );
}
