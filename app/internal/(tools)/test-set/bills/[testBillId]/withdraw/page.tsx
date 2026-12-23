import { guardPage } from "@/units/internal-ui/access/guardPage";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";
import { WithdrawPage } from "@/units/internal-ui/testset/WithdrawPage";

/* `/internal/test-set/bills/{testBillId}/withdraw` (internal-ui W13; I4; Step 37): ops only. */
const PATTERN = "/internal/test-set/bills/{testBillId}/withdraw";

export default async function WithdrawRoute({
  params,
}: {
  readonly params: Promise<{ testBillId: string }>;
}) {
  const { testBillId } = await params;
  const decision = await guardPage(PATTERN, { testBillId });
  return (
    <GuardedPage decision={decision} currentPath="/internal/test-set/bills">
      {() => <WithdrawPage testBillId={testBillId} pagePath={pathOf(PATTERN, { testBillId })} />}
    </GuardedPage>
  );
}
