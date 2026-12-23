import { guardPage } from "@/units/internal-ui/access/guardPage";
import { AccountsPage } from "@/units/internal-ui/admin/AccountsPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/admin/accounts` (internal-ui W20; code-generation Step 44). */
const PATTERN = "/internal/admin/accounts";

export default async function AccountsRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {() => <AccountsPage />}
    </GuardedPage>
  );
}
