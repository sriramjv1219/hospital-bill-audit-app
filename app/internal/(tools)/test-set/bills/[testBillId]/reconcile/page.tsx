import { guardPage } from "@/units/internal-ui/access/guardPage";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";
import { ReconcilePage } from "@/units/internal-ui/testset/ReconcilePage";

/* `/internal/test-set/bills/{testBillId}/reconcile` (internal-ui W10; code-generation Step 36). */
const PATTERN = "/internal/test-set/bills/{testBillId}/reconcile";

export default async function ReconcileRoute({
  params,
}: {
  readonly params: Promise<{ testBillId: string }>;
}) {
  const { testBillId } = await params;
  const decision = await guardPage(PATTERN, { testBillId });
  return (
    <GuardedPage decision={decision} currentPath="/internal/test-set/bills">
      {() => <ReconcilePage testBillId={testBillId} pagePath={pathOf(PATTERN, { testBillId })} />}
    </GuardedPage>
  );
}
