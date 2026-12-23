import type { StaffRole } from "@/contracts/types/interfaces/units";
import { InternalLink, LIST_LINK } from "@/units/internal-ui/shell/InternalLink";
import { visibleAreas } from "@/units/internal-ui/shell/navItems";
import { t } from "@/text/catalogue";

/*
 * The area navigation (internal-ui W1 step 7; BR1.3; code-generation Step 17): only the areas and
 * pages the session's roles allow. The current page is marked `aria-current="page"`.
 */
export function AreaNav({
  roles,
  currentPath,
  notBuilt,
}: {
  readonly roles: readonly StaffRole[];
  readonly currentPath?: string;
  readonly notBuilt?: ReadonlySet<string>;
}) {
  const areas = visibleAreas(roles, notBuilt);
  if (areas.length === 0) return null;
  return (
    <nav aria-label={t("internal.nav-label")} data-testid="area-nav">
      <ul className="flex flex-col gap-4">
        {areas.map((a) => (
          <li key={a.area}>
            <h2 className="text-sm font-semibold uppercase text-muted-foreground">{t(a.area)}</h2>
            <ul className="mt-1 flex flex-col gap-1">
              {a.items.map((item) => (
                <li key={item.path}>
                  <InternalLink
                    href={item.path}
                    prefetch={item.prefetch}
                    current={item.path === currentPath}
                    className={LIST_LINK}
                  >
                    {t(item.text)}
                  </InternalLink>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </nav>
  );
}
