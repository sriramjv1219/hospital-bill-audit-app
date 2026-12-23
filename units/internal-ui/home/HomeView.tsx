import type { StaffRole } from "@/contracts/types/interfaces/units";
import { InternalLink, LIST_LINK } from "@/units/internal-ui/shell/InternalLink";
import { visibleAreas } from "@/units/internal-ui/shell/navItems";
import { t } from "@/text/catalogue";

/*
 * The Home page's content (internal-ui functional-spec section 3; code-generation Step 18): links by
 * role, nothing else. It calls no API. An area appears only when one of its built pages allows one
 * of the roles; test-set links never prefetch (BR1.6).
 */
export function HomeView({
  roles,
  notBuilt,
}: {
  readonly roles: readonly StaffRole[];
  readonly notBuilt?: ReadonlySet<string>;
}) {
  const areas = visibleAreas(roles, notBuilt);
  return (
    <section data-testid="home" className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">{t("internal.home.heading")}</h1>
      <p>{t("internal.home.intro")}</p>
      {areas.map((a) => (
        <section key={a.area} aria-labelledby={`home-${a.area}`} className="flex flex-col gap-1">
          <h2 id={`home-${a.area}`} className="text-lg font-semibold">
            {t(a.area)}
          </h2>
          <ul className="flex flex-col gap-1">
            {a.items.map((item) => (
              <li key={item.path}>
                <InternalLink href={item.path} prefetch={item.prefetch} className={LIST_LINK}>
                  {t(item.text)}
                </InternalLink>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}
