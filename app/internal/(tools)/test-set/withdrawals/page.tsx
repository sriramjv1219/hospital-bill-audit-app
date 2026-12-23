import { guardPage } from "@/units/internal-ui/access/guardPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";
import { WithdrawByCodePage } from "@/units/internal-ui/testset/WithdrawPage";

/* `/internal/test-set/withdrawals` (internal-ui W13 step 3; BR2.3; Step 37): ops, with step-up. */
const PATTERN = "/internal/test-set/withdrawals";

export default async function WithdrawalsRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {() => <WithdrawByCodePage />}
    </GuardedPage>
  );
}
