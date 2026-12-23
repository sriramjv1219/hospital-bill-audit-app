import { guardPage } from "@/units/internal-ui/access/guardPage";
import { HOME_PAGE } from "@/units/internal-ui/access/pageRoles";
import { HomeView } from "@/units/internal-ui/home/HomeView";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/*
 * `/internal`, the Home page (internal-ui functional-spec section 3; code-generation Step 18): any
 * staff role; links by role only. The guard runs here, in the page, on every request.
 */
export default async function HomePage() {
  const decision = await guardPage(HOME_PAGE);
  return (
    <GuardedPage decision={decision} currentPath={HOME_PAGE}>
      {(staff) => <HomeView roles={staff.roles} />}
    </GuardedPage>
  );
}
