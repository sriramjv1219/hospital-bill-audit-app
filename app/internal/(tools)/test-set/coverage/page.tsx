import { guardPage } from "@/units/internal-ui/access/guardPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";
import { CoveragePage } from "@/units/internal-ui/testset/CoveragePage";

/* `/internal/test-set/coverage` (internal-ui W15; code-generation Step 39). */
const PATTERN = "/internal/test-set/coverage";

export default async function CoverageRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {() => <CoveragePage />}
    </GuardedPage>
  );
}
