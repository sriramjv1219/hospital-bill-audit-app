import { guardPage } from "@/units/internal-ui/access/guardPage";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";
import { RedactionPage } from "@/units/internal-ui/testset/QuarantinePages";

/* `/internal/test-set/quarantine/{testBillId}` (internal-ui W14 step 2; Step 38): ops only. */
const PATTERN = "/internal/test-set/quarantine/{testBillId}";

export default async function RedactionRoute({
  params,
}: {
  readonly params: Promise<{ testBillId: string }>;
}) {
  const { testBillId } = await params;
  const decision = await guardPage(PATTERN, { testBillId });
  return (
    <GuardedPage decision={decision} currentPath="/internal/test-set/quarantine">
      {() => <RedactionPage testBillId={testBillId} pagePath={pathOf(PATTERN, { testBillId })} />}
    </GuardedPage>
  );
}
