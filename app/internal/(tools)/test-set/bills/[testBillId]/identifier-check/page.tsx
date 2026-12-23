import { guardPage } from "@/units/internal-ui/access/guardPage";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";
import { IdentifierCheckPage } from "@/units/internal-ui/testset/IdentifierCheckPage";

/* `/internal/test-set/bills/{testBillId}/identifier-check` (internal-ui W12; BR4.4; Step 34). */
const PATTERN = "/internal/test-set/bills/{testBillId}/identifier-check";

export default async function IdentifierCheckRoute({
  params,
}: {
  readonly params: Promise<{ testBillId: string }>;
}) {
  const { testBillId } = await params;
  const decision = await guardPage(PATTERN, { testBillId });
  return (
    <GuardedPage decision={decision} currentPath="/internal/test-set/bills">
      {() => (
        <IdentifierCheckPage testBillId={testBillId} pagePath={pathOf(PATTERN, { testBillId })} />
      )}
    </GuardedPage>
  );
}
