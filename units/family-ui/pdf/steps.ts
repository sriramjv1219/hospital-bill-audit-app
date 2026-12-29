// The device PDF's layout (family-ui code generation Step 40; W20 steps 2 and 3; performance design
// section 4, step 3). The report becomes a list of blocks in reading order; a step function then
// lays out and writes ONE A4 page per call, so the builder can yield to the browser between pages.
// A block that runs over a page break (a long finding, say) is split at the break, so no step
// holds more than one page. Text is real, selectable text in reading order; report wording is
// written as text, never interpreted, so text holding markup appears as those characters.
import type { GeneratedLetter, ReportContent } from "@/contracts/types/shapes";
import { t, tf } from "@/text/catalogue";
import { paragraphString } from "@/units/family-ui/report/ParagraphText";
import { showText, textWidth, wrapText, type Face } from "./fonts";
import { PAGE_HEIGHT, PAGE_WIDTH, PdfWriter, TOTAL_FORM } from "./writer";

/** The dispute pack of a report (FR11.2), when the family asked for it. */
export type DisputePack = NonNullable<ReportContent["disputePack"]>;

/** What the report PDF may add (BR7.9): the dispute pack and the family's edited letters. */
export interface PdfOptions {
  readonly disputePack?: DisputePack;
  /** letterType → the family's edited body, used in place of the generated body. */
  readonly editedLetters?: Readonly<Record<string, string>>;
}

/** The kinds of text block, each with its own type size and spacing. */
export type TextKind = "title" | "heading" | "subheading" | "text" | "strong" | "small" | "item";

/** One block of the document, in reading order. */
export type Block =
  | { readonly kind: TextKind; readonly text: string }
  | { readonly kind: "gap" }
  | { readonly kind: "page-break" };

interface Style {
  readonly size: number;
  readonly leading: number;
  readonly face: Face;
  readonly before: number;
  readonly indent: number;
  readonly keepWithNext: boolean;
}

const STYLES: Readonly<Record<TextKind, Style>> = {
  title: { size: 18, leading: 24, face: "bold", before: 0, indent: 0, keepWithNext: true },
  heading: { size: 14, leading: 19, face: "bold", before: 12, indent: 0, keepWithNext: true },
  subheading: { size: 11.5, leading: 15, face: "bold", before: 8, indent: 0, keepWithNext: true },
  text: { size: 10.5, leading: 14, face: "regular", before: 3, indent: 0, keepWithNext: false },
  strong: { size: 10.5, leading: 14, face: "bold", before: 4, indent: 0, keepWithNext: false },
  small: { size: 9, leading: 12, face: "regular", before: 2, indent: 0, keepWithNext: false },
  item: { size: 10.5, leading: 14, face: "regular", before: 2, indent: 14, keepWithNext: false },
};

/** The page margins, in points. */
export const MARGIN = 56;
const TOP = PAGE_HEIGHT - MARGIN;
const BOTTOM = 72;
const FOOTER_Y = 40;
const FOOTER_SIZE = 8;
const GAP = 8;
/** The width text is wrapped to. */
export const TEXT_WIDTH = PAGE_WIDTH - 2 * MARGIN;
const BULLET = "\u2022";

/** The footer text before and after the page total ("Page {page} of {total}"). */
function footerParts(page: number): { before: string; after: string } {
  const template = t("family.pdf.page");
  const at = template.indexOf("{total}");
  const head = at < 0 ? template : template.slice(0, at);
  return {
    before: head.replace("{page}", String(page)),
    after: at < 0 ? "" : template.slice(at + "{total}".length),
  };
}

/** A block being placed: its wrapped lines still to place, and whether it has started. */
interface Pending {
  readonly style: Style;
  readonly lines: string[];
  started: boolean;
}

/** A started layout: `step()` writes one page and answers whether another is left. */
export interface PdfSteps {
  step(): boolean;
  finish(): Uint8Array[];
  readonly pageCount: number;
}

/** Lays `blocks` out on A4 pages, one page per `step()`. */
export function layoutSteps(title: string, blocks: readonly Block[]): PdfSteps {
  const writer = new PdfWriter();
  let index = 0;
  let pending: Pending | undefined;

  const done = () => index >= blocks.length && pending === undefined;

  function page(): string {
    const ops: string[] = ["0 g"];
    let cursor = TOP;
    let empty = true;
    for (;;) {
      if (!pending) {
        if (index >= blocks.length) break;
        const block = blocks[index]!;
        if (block.kind === "page-break") {
          index += 1;
          if (empty) continue;
          break;
        }
        if (block.kind === "gap") {
          index += 1;
          if (!empty) cursor -= GAP;
          continue;
        }
        const style = STYLES[block.kind];
        const lines = wrapText(block.text, TEXT_WIDTH - style.indent, style.size, style.face);
        const before = empty ? 0 : style.before;
        const keep = style.keepWithNext ? STYLES.text.leading : 0;
        // A heading is kept with the first line after it; a block whose first line does not fit
        // starts on the next page.
        if (!empty && cursor - before - style.leading - keep < BOTTOM) break;
        index += 1;
        cursor -= before;
        pending = { style, lines, started: false };
      }
      const { style, lines } = pending;
      while (lines.length > 0 && cursor - style.leading >= BOTTOM) {
        const line = lines.shift()!;
        const baseline = cursor - style.size;
        if (style.indent > 0 && !pending.started) {
          ops.push(`BT ${MARGIN} ${baseline} Td ${showText(BULLET, style.size, style.face)} ET`);
        }
        ops.push(
          `BT ${MARGIN + style.indent} ${baseline} Td ${showText(line, style.size, style.face)} ET`,
        );
        pending.started = true;
        cursor -= style.leading;
        empty = false;
      }
      if (lines.length > 0) break;
      pending = undefined;
    }
    const pageNumber = writer.pageCount + 1;
    const footer = footerParts(pageNumber);
    ops.push(`BT ${MARGIN} ${FOOTER_Y} Td ${showText(footer.before, FOOTER_SIZE, "regular")} ET`);
    const totalAt = MARGIN + textWidth(footer.before, FOOTER_SIZE, "regular");
    ops.push(`q 1 0 0 1 ${totalAt.toFixed(2)} ${FOOTER_Y} cm /${TOTAL_FORM} Do Q`);
    return ops.join("\n");
  }

  return {
    step() {
      if (done() && writer.pageCount > 0) return false;
      writer.addPage(page());
      return !done();
    },
    finish() {
      while (!done() || writer.pageCount === 0) this.step();
      return writer.finish(title, (pages) => {
        const { after } = footerParts(pages);
        return `BT 0 0 Td ${showText(`${pages}${after}`, FOOTER_SIZE, "regular")} ET`;
      });
    },
    get pageCount() {
      return writer.pageCount;
    },
  };
}

// ---------- the report's content (W20 step 2) ----------

type FindingView = ReportContent["findingsByCategory"]["groups"][number]["findings"][number];
type Evidence = FindingView["evidence"][number];

const join = (...parts: (string | undefined)[]) => parts.filter((p) => p).join(" \u2014 ");

const text = (value: string): Block => ({ kind: "text", text: value });
const strong = (value: string): Block => ({ kind: "strong", text: value });
const small = (value: string): Block => ({ kind: "small", text: value });
const item = (value: string): Block => ({ kind: "item", text: value });
const heading = (value: string): Block => ({ kind: "heading", text: value });
const subheading = (value: string): Block => ({ kind: "subheading", text: value });
const labelled = (label: string, value: string) => text(`${label}: ${value}`);

function evidenceLine(e: Evidence): string {
  return join(e.locationText, e.textAsRead, e.amountText, e.referenceText);
}

function findingBlocks(f: FindingView): Block[] {
  return [
    { kind: "gap" },
    strong(f.plainName),
    small(join(f.classText, f.confidenceText, f.amountText, f.routeText)),
    labelled(t("family.finding.what-it-is"), paragraphString(f.explanation)),
    labelled(t("family.finding.what-we-noticed"), paragraphString(f.observation)),
    labelled(t("family.finding.why-wrong"), paragraphString(f.potentialConcern)),
    ...f.evidence.map((e) => item(evidenceLine(e))),
    ...f.followUpActions.flatMap((a) => [
      labelled(t("family.finding.what-to-do"), paragraphString(a.ask)),
      labelled(t("family.finding.who-to-ask"), a.whomText),
      ...(a.attachText ? [labelled(t("family.finding.what-to-attach"), a.attachText)] : []),
      ...(a.byWhenText ? [labelled(t("family.finding.by-when"), a.byWhenText)] : []),
    ]),
  ];
}

/** A part still checking is named, never drawn half-empty. */
function stillChecking(state: "ready" | "still-checking"): Block[] {
  return state === "still-checking" ? [text(t("family.report.still-checking"))] : [];
}

function deskBlocks(report: ReportContent): Block[] {
  const desk = report.billingDeskSummary;
  const more =
    desk.moreText ??
    (desk.moreCount > 0 ? tf("family.pdf.more-points", { count: desk.moreCount }) : undefined);
  return [
    { kind: "title", text: desk.heading },
    ...stillChecking(desk.state),
    ...(desk.pleaseCorrect.length > 0
      ? [
          subheading(t("family.desk.please-correct")),
          ...desk.pleaseCorrect.map((d) => item(d.text)),
        ]
      : []),
    ...(desk.pleaseExplain.length > 0
      ? [
          subheading(t("family.desk.please-explain")),
          ...desk.pleaseExplain.map((d) => item(d.text)),
        ]
      : []),
    ...(more ? [text(more)] : []),
    ...(desk.chooseText ? [text(desk.chooseText)] : []),
  ];
}

function summaryBlocks(report: ReportContent): Block[] {
  const { summary, billBreakdown } = report;
  return [
    { kind: "title", text: t("family.report.heading") },
    heading(t("family.report.summary")),
    ...stillChecking(summary.state),
    ...(summary.headline ? [strong(paragraphString(summary.headline))] : []),
    text(paragraphString(summary.scopeStatement)),
    ...(summary.topThree.length > 0
      ? [
          subheading(t("family.report.top-three")),
          ...summary.topThree.flatMap((top) => [
            strong(`${top.rank}. ${join(top.plainName, top.amountText)}`),
            text(paragraphString(top.whatToDo)),
          ]),
        ]
      : []),
    ...(summary.reconciledTotalText ? [text(summary.reconciledTotalText)] : []),
    heading(t("family.report.breakdown")),
    ...stillChecking(billBreakdown.state),
    ...billBreakdown.rows.map((row) => item(`${row.label}: ${row.amountText}`)),
    ...(billBreakdown.message ? [text(paragraphString(billBreakdown.message))] : []),
    heading(t("family.report.limitations")),
    ...report.limitations.map((l) => text(paragraphString(l))),
  ];
}

function findingsBlocks(report: ReportContent): Block[] {
  const part = report.findingsByCategory;
  return [
    heading(t("family.report.findings")),
    ...stillChecking(part.state),
    ...part.groups.flatMap((group) => [
      subheading(group.category),
      ...group.findings.flatMap(findingBlocks),
    ]),
    ...(part.folded.findings.length > 0
      ? [subheading(part.folded.label), ...part.folded.findings.flatMap(findingBlocks)]
      : []),
  ];
}

function appendixBlocks(report: ReportContent): Block[] {
  const part = report.lineAppendix;
  return [
    heading(t("family.report.appendix")),
    ...stillChecking(part.state),
    ...part.rows.flatMap((row) => [
      item(join(row.locationText, row.textAsRead, row.categoryText, row.amountText)),
      ...(row.explanation ? [small(paragraphString(row.explanation))] : []),
    ]),
  ];
}

function checksBlocks(report: ReportContent): Block[] {
  const part = report.checks;
  return [
    heading(t("family.report.checks")),
    ...stillChecking(part.state),
    ...(part.performed.length > 0
      ? [subheading(t("family.report.checks-performed")), ...part.performed.map(item)]
      : []),
    ...(part.notRun.length > 0
      ? [
          subheading(t("family.report.checks-not-run")),
          ...part.notRun.map((g) =>
            item(`${g.label}: ${g.checks.map((c) => c.plainName).join(", ")}`),
          ),
        ]
      : []),
  ];
}

function ladderBlocks(ladder: ReportContent["nextSteps"]["ladder"]): Block[] {
  return [
    subheading(t("family.letters.ladder-heading")),
    ...ladder.steps.map((s) => item(join(s.whoText, s.deadlineText, s.whenApplicable))),
    text(paragraphString(ladder.afterPaymentStatement)),
  ];
}

function nextStepsBlocks(report: ReportContent): Block[] {
  const part = report.nextSteps;
  return [
    heading(t("family.report.jump.next-steps")),
    ...stillChecking(part.state),
    ...(part.letters.length > 0
      ? [
          subheading(t("family.report.jump.letters")),
          ...[...part.letters].sort((a, b) => a.order - b.order).map((l) => item(l.title)),
        ]
      : []),
    ...(part.nppaPointer ? [text(paragraphString(part.nppaPointer))] : []),
    ...ladderBlocks(part.ladder),
    // AC6.3.2 and BR9.8: from family-ui's own catalogue, as on screen (OQ-FU6).
    strong(t("family.report.no-contact")),
    ...(part.nextTimeTips.length > 0
      ? [
          subheading(t("family.letters.next-time")),
          ...part.nextTimeTips.map((tip) => item(paragraphString(tip))),
        ]
      : []),
    ...(part.complexNote ? [text(paragraphString(part.complexNote))] : []),
  ];
}

function checklistBlocks(report: ReportContent): Block[] {
  const items = report.checklist.items;
  return [
    heading(t("family.pdf.checklist-heading")),
    ...(items.length > 0
      ? items.map((i) => item(join(i.plainName, i.amountText)))
      : [text(t("family.pdf.nothing-chosen"))]),
  ];
}

function letterBody(body: string): Block[] {
  return body.split(/\r?\n/).map((line) => (line.trim() ? text(line) : { kind: "gap" as const }));
}

function disputePackBlocks(pack: DisputePack, edited: PdfOptions["editedLetters"]): Block[] {
  return [
    { kind: "page-break" },
    heading(t("family.pdf.dispute-pack")),
    subheading(t("family.pdf.evidence-index")),
    ...pack.evidenceIndex.map((e) => item(evidenceLine(e))),
    ...pack.letters.flatMap((letter) => [
      subheading(letter.title),
      ...letterBody(edited?.[letter.letterType] ?? letter.body),
      small(letter.disclaimer),
    ]),
    ...ladderBlocks(pack.ladder),
  ];
}

function closingBlocks(report: ReportContent): Block[] {
  const v = report.versions;
  return [
    heading(t("family.report.disclaimers")),
    ...report.disclaimers.map((d) => text(paragraphString(d))),
    { kind: "gap" },
    small(`${t("family.report.versions.rules")}: ${v.ruleLibraryVersion}`),
    small(
      `${t("family.report.versions.references")}: ${Object.entries(v.referenceDataVersions)
        .map(([name, version]) => `${name} ${version}`)
        .join(", ")}`,
    ),
    small(`${t("family.report.versions.content")}: ${v.contentVersion}`),
    small(`${t("family.report.versions.generated")}: ${v.generatedAtText}`),
  ];
}

/**
 * The report in reading order (W20 step 2): page 1 the Billing Desk Summary; then the summary,
 * Top 3, Bill Breakdown and limitations; the findings by category with their evidence; the line
 * appendix; the checks performed and not run; the next steps with the ladder and the no-contact
 * sentence; the checklist; the dispute pack when included; the disclaimers and the versions.
 */
export function reportBlocks(report: ReportContent, options: PdfOptions = {}): Block[] {
  return [
    ...deskBlocks(report),
    { kind: "page-break" },
    ...summaryBlocks(report),
    ...findingsBlocks(report),
    ...appendixBlocks(report),
    ...checksBlocks(report),
    ...nextStepsBlocks(report),
    ...checklistBlocks(report),
    ...(options.disputePack ? disputePackBlocks(options.disputePack, options.editedLetters) : []),
    ...closingBlocks(report),
  ];
}

/** One letter (W21 step 4): its title, its body as edited, and its disclaimer below. */
export function letterBlocks(letter: GeneratedLetter, edited?: string): Block[] {
  return [
    { kind: "title", text: letter.title },
    ...letterBody(edited ?? letter.body),
    { kind: "gap" },
    small(letter.disclaimer),
  ];
}

/** The document title of the report PDF. */
export function reportTitle(): string {
  return `${t("app.title")} - ${t("family.report.heading")}`;
}
