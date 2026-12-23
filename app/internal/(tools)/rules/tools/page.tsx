import { guardPage } from "@/units/internal-ui/access/guardPage";
import { RuleToolsPage } from "@/units/internal-ui/rules/RuleToolsPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/rules/tools` (internal-ui W8; code-generation Step 25): ops only. */
const PATTERN = "/internal/rules/tools";

export default async function RuleToolsRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {() => <RuleToolsPage />}
    </GuardedPage>
  );
}
