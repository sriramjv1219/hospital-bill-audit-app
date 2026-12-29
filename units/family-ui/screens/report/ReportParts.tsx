"use client";
// The parts of M6 (W16 step 2; BR7.1; frontend-components M6): each draws one part of
// `ReportContent` exactly as given, as React text, with "Still checking" for a part in state
// `still-checking`. Control labels come from the catalogue; the report adds every other word. Each
// part keeps the walking skeleton's `report-part-<part>` test ID (plan Q1 A).
import { forwardRef, memo, useState, type ReactNode, type Ref } from "react";
import { Button } from "@/components/ui/button";
import type { ReportContent } from "@/contracts/types/shapes";
import { FAMILY_VOCAB, t, type TextKey } from "@/text/catalogue";
import { ParagraphText } from "@/units/family-ui/report/ParagraphText";
import type { ReportFinding } from "@/units/family-ui/report/changeNotice";
import { ChoiceGroup } from "@/units/family-ui/parts/ChoiceGroup";
import { ClassLabel } from "@/units/family-ui/parts/ClassLabel";
import { ShowMore } from "@/units/family-ui/parts/ShowMore";

type PartState = "ready" | "still-checking";

/** A report part: a section with its heading, its state and the skeleton's test ID. */
export function Part({
  id,
  heading,
  state,
  children,
  className,
}: {
  readonly id: string;
  readonly heading: string;
  readonly state: PartState;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <section
      aria-labelledby={`report-part-${id}-heading`}
      className={`mt-8 ${className ?? ""}`}
      data-testid={`report-part-${id}`}
      data-state={state}
    >
      <h2 id={`report-part-${id}-heading`} className="text-xl font-semibold" tabIndex={-1}>
        {heading}
      </h2>
      {state === "still-checking" ? (
        <p className="mt-2" data-testid={`report-part-${id}-still-checking`}>
          {t("family.report.still-checking")}
        </p>
      ) : (
        children
      )}
    </section>
  );
}

/** The limitations, as given (always ready). */
export function Limitations({ report }: { readonly report: ReportContent }) {
  return (
    <Part id="limitations" heading={t("family.report.limitations")} state="ready">
      {report.limitations.map((p, i) => (
        <ParagraphText key={i} paragraph={p} className="mt-2" />
      ))}
    </Part>
  );
}

/** The summary: headline, scope statement, Top 3 and the reconciled total (W16 step 2). */
export function Summary({ report }: { readonly report: ReportContent }) {
  const s = report.summary;
  return (
    <Part id="summary" heading={t("family.report.summary")} state={s.state}>
      {s.headline ? <ParagraphText paragraph={s.headline} className="mt-2 text-lg" /> : null}
      <ParagraphText paragraph={s.scopeStatement} className="mt-2" />
      {s.topThree.length > 0 ? (
        <>
          <h3 className="mt-4 font-semibold">{t("family.report.top-three")}</h3>
          <ol className="mt-2 space-y-3" data-testid="report-top-three">
            {s.topThree.map((item) => (
              <li key={item.rank} className="card">
                <p className="font-semibold">
                  {`${item.rank}. ${item.plainName} · `}
                  <span className="tabular-nums">{item.amountText}</span>
                </p>
                <ParagraphText paragraph={item.whatToDo} className="mt-1" />
              </li>
            ))}
          </ol>
        </>
      ) : null}
      {s.reconciledTotalText ? <p className="mt-3">{s.reconciledTotalText}</p> : null}
    </Part>
  );
}

/** The Bill Breakdown key of each row, for its bar's colour (finding colours only). */
const BAR_CLASS: Readonly<Record<string, string>> = {
  "likely-errors": "bg-likely-border",
  "worth-asking": "bg-worth-border",
  explained: "bg-explained-border",
  "not-assessed": "bg-border-input/40",
};

const BAR_PAISE = {
  "likely-errors": "likelyErrors",
  "worth-asking": "worthAsking",
  explained: "explained",
  "not-assessed": "notAssessed",
} as const;

/** The Bill Breakdown as a table with a caption, and a bar hidden from screen readers. */
export function BillBreakdown({ report }: { readonly report: ReportContent }) {
  const b = report.billBreakdown;
  const total = b.billTotal ?? 0;
  return (
    <Part id="breakdown" heading={t("family.report.breakdown")} state={b.state}>
      {b.rows.length > 0 ? (
        <>
          {total > 0 ? (
            <div aria-hidden="true" className="mt-3 flex h-3 w-full overflow-hidden rounded-full">
              {b.rows.map((row) => {
                const paise = b[BAR_PAISE[row.part]] ?? 0;
                return (
                  <span
                    key={row.part}
                    className={BAR_CLASS[row.part]}
                    style={{ width: `${Math.max(0, Math.min(100, (paise / total) * 100))}%` }}
                  />
                );
              })}
            </div>
          ) : null}
          <table className="mt-3 w-full text-left" data-testid="report-breakdown-table">
            <caption className="sr-only">{t("family.report.breakdown")}</caption>
            <thead>
              <tr>
                <th scope="col" className="py-1">
                  {t("family.report.breakdown-part")}
                </th>
                <th scope="col" className="py-1 text-right">
                  {t("family.report.breakdown-amount")}
                </th>
              </tr>
            </thead>
            <tbody>
              {b.rows.map((row) => (
                <tr key={row.part} className="border-t border-border-input/30">
                  <th scope="row" className="py-2 font-normal">
                    {row.label}
                  </th>
                  <td className="py-2 text-right tabular-nums">{row.amountText}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
      {b.message ? <ParagraphText paragraph={b.message} className="mt-2" /> : null}
    </Part>
  );
}

/** "On this page": in-page links to the findings, the desk summary and the letters. */
export function JumpTo() {
  const links: { href: string; key: TextKey }[] = [
    { href: "#report-part-findings-heading", key: "family.report.jump.findings" },
    { href: "#report-part-desk-summary-heading", key: "family.report.jump.desk" },
    { href: "#report-part-next-steps-heading", key: "family.report.jump.letters" },
  ];
  return (
    <nav aria-label={t("family.report.jump-to")} className="mt-6" data-testid="report-jump-to">
      <p className="font-semibold">{t("family.report.jump-to")}</p>
      <ul className="mt-1 flex flex-wrap gap-x-6">
        {links.map((l) => (
          <li key={l.href}>
            <a href={l.href} className="inline-flex min-h-11 items-center text-primary underline">
              {t(l.key)}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The four filters of the findings list (W16 step 2). */
export const FINDING_FILTERS = ["all", "likely-error", "worth-asking", "explained"] as const;
/** One finding filter. */
export type FindingFilterValue = (typeof FINDING_FILTERS)[number];

const FILTER_CLASS: Readonly<Record<Exclude<FindingFilterValue, "all">, string>> = {
  "likely-error": "Likely error",
  "worth-asking": "Worth asking",
  explained: "Explained",
};

/** True when a finding shows under a filter. */
export function matchesFilter(finding: ReportFinding, filter: FindingFilterValue): boolean {
  return filter === "all" || finding.classText === FILTER_CLASS[filter];
}

/** The filter: four native radio buttons, styled as a segmented control. */
export function FindingFilter({
  value,
  onChange,
}: {
  readonly value: FindingFilterValue;
  readonly onChange: (value: FindingFilterValue) => void;
}) {
  return (
    <fieldset className="mt-4" data-testid="report-filter">
      <legend className="font-semibold">{t("family.report.filter.label")}</legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {FINDING_FILTERS.map((f) => (
          <label
            key={f}
            htmlFor={`report-filter-${f}`}
            className="flex min-h-11 items-center gap-2 rounded-lg border border-border-input px-3 has-[:checked]:border-primary has-[:checked]:font-semibold"
          >
            <input
              id={`report-filter-${f}`}
              type="radio"
              name="report-filter"
              value={f}
              checked={value === f}
              onChange={() => onChange(f)}
              className="size-5"
              data-testid={`report-filter-${f}`}
            />
            <span>{t(`family.report.filter.${f}`)}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const CONFIDENCE_KEY = {
  High: "family.finding.confidence.high",
  Medium: "family.finding.confidence.medium",
  Low: "family.finding.confidence.low",
} as const;

/** The confidence of a finding as text ("High confidence"). */
export function confidenceText(finding: ReportFinding): string {
  return t(CONFIDENCE_KEY[finding.confidenceText]);
}

/** Punctuation between the parts of a card's name, heard but not seen. */
function Sep({ text }: { readonly text: string }) {
  return <span className="sr-only">{text}</span>;
}

/** The props of a finding card. */
export interface FindingCardProps {
  readonly finding: ReportFinding;
  readonly selected: boolean;
  /** True on desktop: the card is a button; on a phone it is one link. */
  readonly asButton: boolean;
  readonly updating: boolean;
  readonly onOpen: (finding: ReportFinding) => void;
}

/** One finding card: the whole card is one link (phone) or one button (desktop). */
export const FindingCard = memo(
  forwardRef<HTMLElement, FindingCardProps>(function FindingCard(
    { finding, selected, asButton, updating, onOpen },
    ref,
  ) {
    const body = (
      <>
        {/* The card's name is its own text: class, confidence, name, amount and route, with
            separators heard by screen readers only (frontend-components M6). */}
        <span className="flex flex-wrap items-center gap-2">
          <ClassLabel classText={finding.classText} />
          <Sep text=", " />
          <span className="text-sm">{confidenceText(finding)}</span>
          <Sep text=": " />
          {updating ? (
            <span className="text-sm font-semibold" data-testid="report-finding-updating">
              {t("family.report.updating-mark")}
            </span>
          ) : null}
        </span>
        <span className="mt-1 block font-semibold">{finding.plainName}</span>
        <Sep text=", " />
        <span className="mt-1 block tabular-nums">{finding.amountText}</span>
        <Sep text=", " />
        <span className="mt-1 block text-sm">{finding.routeText}</span>
      </>
    );
    const className = `card block w-full text-left ${selected ? "border-primary" : ""}`;
    return asButton ? (
      <button
        ref={ref as Ref<HTMLButtonElement>}
        type="button"
        className={className}
        aria-pressed={selected}
        onClick={() => onOpen(finding)}
        data-testid="report-finding"
      >
        {body}
      </button>
    ) : (
      <a
        ref={ref as Ref<HTMLAnchorElement>}
        href="/report"
        className={className}
        onClick={(event) => {
          event.preventDefault();
          onOpen(finding);
        }}
        data-testid="report-finding"
      >
        {body}
      </a>
    );
  }),
);

/** The checks performed and not run, with "Fix a line" beside waiting checks (W16 step 7). */
export function ChecksPart({
  report,
  onFixWaiting,
}: {
  readonly report: ReportContent;
  readonly onFixWaiting: () => void;
}) {
  const c = report.checks;
  return (
    <Part id="checks" heading={t("family.report.checks")} state={c.state}>
      {c.performed.length > 0 ? (
        <>
          <h3 className="mt-3 font-semibold">{t("family.report.checks-performed")}</h3>
          <ul className="mt-1 list-disc pl-5" data-testid="report-checks-performed">
            {c.performed.map((name, i) => (
              <li key={i}>{name}</li>
            ))}
          </ul>
        </>
      ) : null}
      {c.notRun.length > 0 ? (
        <>
          <h3 className="mt-3 font-semibold">{t("family.report.checks-not-run")}</h3>
          {c.notRun.map((group) => (
            <div key={group.reason} className="mt-2" data-testid={`report-not-run-${group.reason}`}>
              <p>{group.label}</p>
              <ul className="mt-1 list-disc pl-5">
                {group.checks.map((check, i) => (
                  <li key={i}>{check.plainName}</li>
                ))}
              </ul>
              {group.reason === "waiting-for-confirmation" ? (
                <Button
                  variant="secondary"
                  className="mt-2"
                  onClick={onFixWaiting}
                  data-testid="report-fix-waiting"
                >
                  {t("family.report.fix-a-line")}
                </Button>
              ) : null}
            </div>
          ))}
        </>
      ) : null}
    </Part>
  );
}

/** The line appendix, folded (every line we read), drawn as text rows. */
export function Appendix({ report }: { readonly report: ReportContent }) {
  const a = report.lineAppendix;
  return (
    <Part id="appendix" heading={t("family.report.appendix")} state={a.state}>
      <ShowMore testId="report-appendix-more">
        {a.rows.map((row, i) => (
          <p key={i} className="mt-1 break-words text-sm">
            {[row.locationText, row.textAsRead, row.categoryText, row.amountText]
              .filter(Boolean)
              .join(" · ")}
          </p>
        ))}
      </ShowMore>
    </Part>
  );
}

/** The Billing Desk Summary items (W19 step 1), shared by the section and the full screen. */
export function DeskItems({
  desk,
  large = false,
}: {
  readonly desk: ReportContent["billingDeskSummary"];
  readonly large?: boolean;
}) {
  const text = large ? "text-2xl" : "";
  return (
    <div className={text}>
      {desk.pleaseCorrect.length > 0 ? (
        <>
          <h3 className="mt-3 font-semibold">{t("family.desk.please-correct")}</h3>
          <ul className="mt-1 list-disc pl-5" data-testid="desk-please-correct">
            {desk.pleaseCorrect.map((item) => (
              <li key={item.findingId}>{item.text}</li>
            ))}
          </ul>
        </>
      ) : null}
      {desk.pleaseExplain.length > 0 ? (
        <>
          <h3 className="mt-3 font-semibold">{t("family.desk.please-explain")}</h3>
          <ul className="mt-1 list-disc pl-5" data-testid="desk-please-explain">
            {desk.pleaseExplain.map((item) => (
              <li key={item.findingId}>{item.text}</li>
            ))}
          </ul>
        </>
      ) : null}
      {desk.moreText ? <p className="mt-3">{desk.moreText}</p> : null}
      {desk.chooseText ? <p className="mt-3">{desk.chooseText}</p> : null}
    </div>
  );
}

/** The ID of "Show full screen", which takes focus back when the full screen closes (W19 step 2). */
export const DESK_FULL_SCREEN_ID = "report-desk-full-screen";

/** The desk summary section on the report, with "Show full screen" and a save action. */
export function DeskSummarySection({
  report,
  onFullScreen,
  save,
}: {
  readonly report: ReportContent;
  readonly onFullScreen: () => void;
  readonly save: ReactNode;
}) {
  const desk = report.billingDeskSummary;
  return (
    <Part id="desk-summary" heading={desk.heading} state={desk.state}>
      <DeskItems desk={desk} />
      <Button
        id={DESK_FULL_SCREEN_ID}
        variant="secondary"
        className="mt-3"
        onClick={onFullScreen}
        data-testid="report-desk-full-screen"
      >
        {t("family.report.show-full-screen")}
      </Button>
      {save}
    </Part>
  );
}

/** The link to the letters and next steps (W16 step 2). */
export function LettersLink({
  report,
  onOpen,
}: {
  readonly report: ReportContent;
  readonly onOpen: () => void;
}) {
  const n = report.nextSteps;
  return (
    <Part id="next-steps" heading={t("family.report.letters-link")} state={n.state}>
      <ul className="mt-2 list-disc pl-5">
        {n.letters.map((l) => (
          <li key={l.letterType}>{l.title}</li>
        ))}
      </ul>
      <Button
        variant="secondary"
        className="mt-3"
        onClick={onOpen}
        data-testid="report-letters-link"
      >
        {t("family.report.letters-link")}
      </Button>
    </Part>
  );
}

/** Sends a plan answer; true when it was recorded. */
export interface PlanSender {
  (answer: string): Promise<boolean>;
}

/** The plan question (W16 step 8; BR9.7): five fixed choices, none pre-selected. */
export function PlanQuestion({ onChoose }: { readonly onChoose: PlanSender }) {
  const [value, setValue] = useState<string | undefined>();
  const [failed, setFailed] = useState(false);
  return (
    <div className="mt-8" data-testid="report-plan">
      <ChoiceGroup
        name="report-plan"
        legend={t("family.report.plan-question")}
        options={FAMILY_VOCAB.plans.map((code) => ({
          value: code,
          label: t(`family.vocab.plan.${code}`),
          testId: `report-plan-${code}`,
        }))}
        value={value}
        error={failed ? t("family.finding.save-failed") : undefined}
        onChange={(answer) => {
          const before = value;
          setValue(answer);
          setFailed(false);
          void onChoose(answer).then((ok) => {
            if (ok) return;
            setValue(before);
            setFailed(true);
          });
        }}
      />
    </div>
  );
}

/** The disclaimers and the version stamp, as given (NFR5.1, NFR17.3). */
export function Disclaimers({ report }: { readonly report: ReportContent }) {
  const v = report.versions;
  const lines: { key: TextKey; value: string; testId: string }[] = [
    {
      key: "family.report.versions.rules",
      value: v.ruleLibraryVersion,
      testId: "report-rule-version",
    },
    {
      key: "family.report.versions.references",
      value: Object.entries(v.referenceDataVersions)
        .map(([name, version]) => `${name} ${version}`)
        .join(", "),
      testId: "report-reference-versions",
    },
    {
      key: "family.report.versions.content",
      value: v.contentVersion,
      testId: "report-content-version",
    },
    {
      key: "family.report.versions.generated",
      value: v.generatedAtText,
      testId: "report-generated-at",
    },
  ];
  return (
    <Part id="disclaimers" heading={t("family.report.disclaimers")} state="ready">
      {report.disclaimers.map((p, i) => (
        <ParagraphText key={i} paragraph={p} className="mt-2 text-sm" />
      ))}
      <dl
        className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm"
        data-testid="report-versions"
      >
        {lines.map((line) => (
          <div key={line.testId} className="contents">
            <dt>{t(line.key)}</dt>
            <dd data-testid={line.testId}>{line.value}</dd>
          </div>
        ))}
      </dl>
    </Part>
  );
}
