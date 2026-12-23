import { guardPage } from "@/units/internal-ui/access/guardPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";
import { LabellingQueuePage } from "@/units/internal-ui/testset/LabellingQueuePage";

/* `/internal/test-set/labelling` (internal-ui W9 step 1; S9; code-generation Step 31). */
const PATTERN = "/internal/test-set/labelling";

export default async function LabellingRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {() => <LabellingQueuePage />}
    </GuardedPage>
  );
}
