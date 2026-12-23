import { guardPage } from "@/units/internal-ui/access/guardPage";
import { PromotionListPage } from "@/units/internal-ui/quality/PromotionListPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/quality/promotions` (internal-ui W17; code-generation Step 27): ops and domain admins. */
const PATTERN = "/internal/quality/promotions";

export default async function PromotionsRoute() {
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {() => <PromotionListPage />}
    </GuardedPage>
  );
}
