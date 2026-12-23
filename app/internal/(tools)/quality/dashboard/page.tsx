import { guardPage } from "@/units/internal-ui/access/guardPage";
import { DashboardPage } from "@/units/internal-ui/quality/DashboardPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/quality/dashboard` (internal-ui W18; S14; code-generation Step 42). */
const PATTERN = "/internal/quality/dashboard";

export default async function DashboardRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {() => <DashboardPage />}
    </GuardedPage>
  );
}
