// The skeleton's minimal reading of `ReportContent` (findings-report plan Step 21; CN-19, NFR7.6):
// each part becomes a heading from the text catalogue, its state, and plain-text paragraphs taken
// from its segments. The report screen draws these as React text nodes and the PDF as text runs,
// never as markup, so a line description holding markup shows as literal characters. family-ui
// replaces this with the real report screens. Pure and client-safe: no request, no storage.
import type { Paragraph, ReportContent } from "@/contracts/types/shapes";
import { t, type TextKey } from "@/text/catalogue";

/** One part of the report as plain text. */
export interface OutlineSection {
  readonly id: string;
  readonly heading: string;
  readonly stillChecking: boolean;
  readonly paragraphs: readonly string[];
}

/** A paragraph's segments as one string; a glossary term carries its explanation after it. */
export function paragraphText(paragraph: Paragraph): string {
  return paragraph.segments
    .map((s) => (s.inlineExplanation ? `${s.text} (${s.inlineExplanation})` : s.text))
    .join("")
    .trim();
}

const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" - ");

function section(
  id: string,
  key: TextKey,
  state: "ready" | "still-checking",
  paragraphs: (string | undefined)[],
): OutlineSection {
  const stillChecking = state === "still-checking";
  return {
    id,
    heading: t(key),
    stillChecking,
    paragraphs: stillChecking
      ? [t("report.still-checking")]
      : paragraphs.filter((p): p is string => typeof p === "string" && p.length > 0),
  };
}

type FindingView = ReportContent["findingsByCategory"]["groups"][number]["findings"][number];

function findingLines(f: FindingView): string[] {
  return [
    join(f.plainName, f.classText, f.amountText, f.routeText),
    paragraphText(f.explanation),
    ...f.evidence.map((e) => join(e.locationText, e.textAsRead, e.amountText)),
  ];
}

/** The report's parts in order, as plain text (functional-spec section 14). */
export function reportOutline(report: ReportContent): OutlineSection[] {
  const { summary, billBreakdown, findingsByCategory, lineAppendix, checks, nextSteps } = report;
  const desk = report.billingDeskSummary;
  return [
    section(
      "limitations",
      "report.part.limitations",
      "ready",
      report.limitations.map(paragraphText),
    ),
    section("summary", "report.part.summary", summary.state, [
      summary.headline && paragraphText(summary.headline),
      paragraphText(summary.scopeStatement),
      ...summary.topThree.map((item) => `${item.rank}. ${join(item.plainName, item.amountText)}`),
      summary.reconciledTotalText,
    ]),
    section("breakdown", "report.part.breakdown", billBreakdown.state, [
      ...billBreakdown.rows.map((row) => `${row.label}: ${row.amountText}`),
      billBreakdown.message && paragraphText(billBreakdown.message),
    ]),
    section("findings", "report.part.findings", findingsByCategory.state, [
      ...findingsByCategory.groups.flatMap((g) => [
        g.category,
        ...g.findings.flatMap(findingLines),
      ]),
      ...(findingsByCategory.folded.findings.length > 0
        ? [
            findingsByCategory.folded.label,
            ...findingsByCategory.folded.findings.flatMap(findingLines),
          ]
        : []),
    ]),
    section("appendix", "report.part.appendix", lineAppendix.state, [
      ...lineAppendix.rows.map((row) =>
        join(row.locationText, row.textAsRead, row.categoryText, row.amountText),
      ),
    ]),
    section("checks", "report.checks-heading", checks.state, [
      checks.performed.length > 0
        ? `${t("report.checks-performed")}: ${checks.performed.join(", ")}`
        : undefined,
      ...checks.notRun.map(
        (group) => `${group.label}: ${group.checks.map((c) => c.plainName).join(", ")}`,
      ),
    ]),
    section("next-steps", "report.part.next-steps", nextSteps.state, [
      ...nextSteps.letters.map((letter) => letter.title),
      nextSteps.nppaPointer && paragraphText(nextSteps.nppaPointer),
      ...nextSteps.ladder.steps.map((step) => join(step.whoText, step.deadlineText)),
      paragraphText(nextSteps.ladder.afterPaymentStatement),
      ...nextSteps.nextTimeTips.map(paragraphText),
      nextSteps.complexNote && paragraphText(nextSteps.complexNote),
    ]),
    section("desk-summary", "report.part.desk-summary", desk.state, [
      desk.heading,
      ...desk.pleaseCorrect.map((item) => item.text),
      ...desk.pleaseExplain.map((item) => item.text),
      desk.moreText,
      desk.chooseText,
    ]),
    section(
      "disclaimers",
      "report.part.disclaimers",
      "ready",
      report.disclaimers.map(paragraphText),
    ),
  ];
}

/** The version lines every report shows (NFR5.1, NFR17.3). */
export function versionLines(report: ReportContent): { label: string; value: string }[] {
  return [
    { label: t("report.rule-version"), value: report.versions.ruleLibraryVersion },
    {
      label: t("report.reference-versions"),
      value: Object.entries(report.versions.referenceDataVersions)
        .map(([name, version]) => `${name} ${version}`)
        .join(", "),
    },
    { label: t("report.content-version"), value: report.versions.contentVersion },
    { label: t("report.generated-at"), value: report.versions.generatedAtText },
  ];
}
