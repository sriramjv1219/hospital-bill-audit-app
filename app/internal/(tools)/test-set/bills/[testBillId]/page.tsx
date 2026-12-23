import { guardPage } from "@/units/internal-ui/access/guardPage";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";
import { TestBillPage } from "@/units/internal-ui/testset/TestBillPage";

/* `/internal/test-set/bills/{testBillId}` (internal-ui W11, W12; D4 item 2; code-generation Step 33). */
const PATTERN = "/internal/test-set/bills/{testBillId}";

export default async function TestBillRoute({
  params,
}: {
  readonly params: Promise<{ testBillId: string }>;
}) {
  const { testBillId } = await params;
  const decision = await guardPage(PATTERN, { testBillId });
  return (
    <GuardedPage decision={decision} currentPath="/internal/test-set/bills">
      {(staff) => (
        <TestBillPage
          testBillId={testBillId}
          pagePath={pathOf(PATTERN, { testBillId })}
          roles={staff.roles}
        />
      )}
    </GuardedPage>
  );
}
