"use client";
// The first look (W13; US3.3; BR5.5; S11; AC3.3.1 to AC3.3.5): the bill's own figures with lakh
// grouping, the largest parts of the bill, and "N things worth a look:" with the topics only, with
// no class and no rupee amount per topic. The one action is "Confirm a few details".
import type { FirstLook } from "@/contracts/types/shapes";
import { t, tf } from "@/text/catalogue";
import { FamilyLink } from "@/units/family-ui/journey/FamilyLink";
import { Money } from "@/units/family-ui/parts/Money";

const FIGURES = [
  ["totalBilled", "family.progress.total-billed"],
  ["advancesPaid", "family.progress.advances-paid"],
  ["balanceDue", "family.progress.balance-due"],
] as const;

/** The first-look card. */
export function FirstLookCard({ look }: { readonly look: FirstLook }) {
  const figures = FIGURES.filter(([field]) => look[field] !== undefined);
  return (
    <section className="mt-6" data-testid="progress-first-look">
      <p className="font-medium">{t("family.progress.first-look-note")}</p>
      {figures.length > 0 ? (
        <dl
          className="mt-4 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1"
          data-testid="progress-figures"
        >
          {figures.map(([field, label]) => (
            <div key={field} className="contents">
              <dt>{t(label)}</dt>
              <dd className="text-right">
                <Money paise={look[field]!} testId={`progress-${field}`} />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {look.largestCategories && look.largestCategories.length > 0 ? (
        <div className="mt-4">
          <h2 className="text-lg font-semibold">{t("family.progress.largest-parts")}</h2>
          <ul className="mt-1 list-disc pl-5" data-testid="progress-largest">
            {look.largestCategories.map((category) => (
              <li key={category}>{category}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {look.count === 0 ? (
        <p className="mt-4" data-testid="progress-nothing">
          {t("family.progress.nothing-stood-out")}
        </p>
      ) : (
        <div className="mt-4">
          <p className="font-semibold" data-testid="progress-worth-a-look">
            {look.count === 1
              ? t("family.progress.worth-a-look-one")
              : tf("family.progress.worth-a-look", { count: look.count })}
          </p>
          <ul className="mt-1 list-disc pl-5" data-testid="progress-topics">
            {look.topics.map((topic, i) => (
              <li key={`${topic}-${i}`}>{topic}</li>
            ))}
          </ul>
        </div>
      )}
      <FamilyLink
        href="/confirm"
        className="btn btn-primary mt-6"
        data-testid="progress-confirm-details"
      >
        {t("family.progress.confirm-details")}
      </FamilyLink>
    </section>
  );
}
