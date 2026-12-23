import { guardPage } from "@/units/internal-ui/access/guardPage";
import { CheckListPage } from "@/units/internal-ui/rules/CheckListPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/rules/checks` (internal-ui W5; code-generation Step 20): ops and domain admins. */
const PATTERN = "/internal/rules/checks";

export default async function ChecksPage() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {() => <CheckListPage />}
    </GuardedPage>
  );
}
