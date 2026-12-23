import { guardPage } from "@/units/internal-ui/access/guardPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";
import { QuarantineListPage } from "@/units/internal-ui/testset/QuarantinePages";

/* `/internal/test-set/quarantine` (internal-ui W14 step 1; code-generation Step 38): ops only. */
const PATTERN = "/internal/test-set/quarantine";

export default async function QuarantineRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {() => <QuarantineListPage />}
    </GuardedPage>
  );
}
