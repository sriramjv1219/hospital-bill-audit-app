import { guardPage } from "@/units/internal-ui/access/guardPage";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import { LabelPage } from "@/units/internal-ui/labelling/LabelPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/test-set/bills/{testBillId}/label` (internal-ui W9; S8, S15, S16; Step 35). */
const PATTERN = "/internal/test-set/bills/{testBillId}/label";

export default async function LabelRoute({
  params,
}: {
  readonly params: Promise<{ testBillId: string }>;
}) {
  const { testBillId } = await params;
  const decision = await guardPage(PATTERN, { testBillId });
  return (
    <GuardedPage decision={decision} currentPath="/internal/test-set/labelling">
      {() => <LabelPage testBillId={testBillId} pagePath={pathOf(PATTERN, { testBillId })} />}
    </GuardedPage>
  );
}
