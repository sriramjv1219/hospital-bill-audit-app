import { guardPage } from "@/units/internal-ui/access/guardPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";
import { TestBillListPage } from "@/units/internal-ui/testset/TestBillListPage";

/* `/internal/test-set/bills` (internal-ui CN-IU7; S3; code-generation Step 31): ops and domain admins. */
const PATTERN = "/internal/test-set/bills";

export default async function TestBillsRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {(staff) => <TestBillListPage canAdd={staff.roles.includes("ops")} />}
    </GuardedPage>
  );
}
