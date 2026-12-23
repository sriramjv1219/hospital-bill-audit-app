import { guardPage } from "@/units/internal-ui/access/guardPage";
import { SupportPage } from "@/units/internal-ui/support/SupportPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/support` (internal-ui W23; US10.4; code-generation Step 45). */
const PATTERN = "/internal/support";

export default async function SupportRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {() => <SupportPage />}
    </GuardedPage>
  );
}
