import { guardPage } from "@/units/internal-ui/access/guardPage";
import { ExportPage } from "@/units/internal-ui/quality/ExportPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/quality/exports` (internal-ui W19; S19; code-generation Step 43). */
const PATTERN = "/internal/quality/exports";

export default async function ExportsRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {() => <ExportPage />}
    </GuardedPage>
  );
}
