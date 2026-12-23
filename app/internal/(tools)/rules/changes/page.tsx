import { guardPage } from "@/units/internal-ui/access/guardPage";
import { ChangeListPage } from "@/units/internal-ui/rules/ChangeListPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/rules/changes` (internal-ui W7; S17; code-generation Step 24): ops and domain admins. */
const PATTERN = "/internal/rules/changes";

export default async function ChangesRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {() => <ChangeListPage />}
    </GuardedPage>
  );
}
