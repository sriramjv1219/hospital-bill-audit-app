import { guardPage } from "@/units/internal-ui/access/guardPage";
import { CataloguePage } from "@/units/internal-ui/library/CataloguePage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/rules/catalogue` (internal-ui W6; CN-IU5; code-generation Step 23): domain admins. */
const PATTERN = "/internal/rules/catalogue";

export default async function Route() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {(staff) => <CataloguePage staffId={staff.staffId} />}
    </GuardedPage>
  );
}
