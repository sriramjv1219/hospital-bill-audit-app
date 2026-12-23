import { guardPage } from "@/units/internal-ui/access/guardPage";
import { AccessLogPage } from "@/units/internal-ui/admin/AccessLogPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/admin/access-log` (internal-ui W21; code-generation Step 44). */
const PATTERN = "/internal/admin/access-log";

export default async function AccessLogRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {() => <AccessLogPage />}
    </GuardedPage>
  );
}
