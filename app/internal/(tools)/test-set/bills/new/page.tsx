import { guardPage } from "@/units/internal-ui/access/guardPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";
import { AddTestBillPage } from "@/units/internal-ui/testset/AddTestBillPage";

/* `/internal/test-set/bills/new` (internal-ui W11; code-generation Step 32): ops only. */
const PATTERN = "/internal/test-set/bills/new";

export default async function AddTestBillRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {(staff) => <AddTestBillPage staffId={staff.staffId} />}
    </GuardedPage>
  );
}
