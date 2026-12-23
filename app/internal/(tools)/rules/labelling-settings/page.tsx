import { guardPage } from "@/units/internal-ui/access/guardPage";
import { LabellingSettingsPage } from "@/units/internal-ui/library/LabellingSettingsPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/rules/labelling-settings` (internal-ui W6; CN-IU5; code-generation Step 23): domain admins. */
const PATTERN = "/internal/rules/labelling-settings";

export default async function Route() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {(staff) => <LabellingSettingsPage staffId={staff.staffId} />}
    </GuardedPage>
  );
}
