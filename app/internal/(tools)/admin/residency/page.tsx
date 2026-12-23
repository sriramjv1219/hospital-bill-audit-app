import { guardPage } from "@/units/internal-ui/access/guardPage";
import { ResidencyPage } from "@/units/internal-ui/admin/ResidencyPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/admin/residency` (internal-ui W22; code-generation Step 44). */
const PATTERN = "/internal/admin/residency";

export default async function ResidencyRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {() => <ResidencyPage />}
    </GuardedPage>
  );
}
