import "@/units/findings-report/boundary";
import type { ReportId } from "@/contracts/types/ids";
import type {
  GeneratedLetter,
  ReportBillDetailsInput,
  ReportContent,
} from "@/contracts/types/shapes";
import { formatIstDateTime } from "@/units/findings-report/format/dateTime";
import { formatRupees } from "@/units/findings-report/format/money";
import { LineIndex } from "@/units/findings-report/build/lineIndex";
import { compareFindings, isFolded } from "@/units/findings-report/build/classing/classing";
import type {
  ReportHead,
  StoredEvidence,
  StoredFinding,
} from "@/units/findings-report/model/stored";
import { Glosser } from "@/units/findings-report/report/glossary";
import {
  compareRank,
  letterOffers,
  topThree,
  type Marks,
} from "@/units/findings-report/report/ranking";
import { CONTENT_VERSION } from "@/units/findings-report/wording/contentVersion";
import { REPORT_DISCLAIMERS } from "@/units/findings-report/wording/disclaimers";
import { GLOSSARY } from "@/units/findings-report/wording/glossary";
import { guidance } from "@/units/findings-report/wording/guidance";
import {
  BREAKDOWN_LABELS,
  CLASS_LABELS,
  CONFIDENCE_LABELS,
  LETTER_TITLES,
  REFERENCE_NAMES,
  ROUTE_LABELS,
  TEXT,
  WHOM_LABELS,
} from "@/units/findings-report/wording/labels";
import { TIPS } from "@/units/findings-report/wording/tips";

/*
 * Assembles `ReportContent` (W4; functional-spec section 14; BR8.3 to BR8.8, BR9, BR11, BR12.8,
 * BR13) from a revision's stored parts, the marks held now and the audience given with the call.
 * Nothing is cached and nothing is written; the audience is never stored (BR11.4). A first-look
 * revision (R-08) carries no finding data: its finding parts are still checking with empty lists,
 * and its next steps hold only the ladder and the tips.
 */

/** What the assembler reads. */
export interface AssembleInput {
  readonly reportId: ReportId;
  readonly revision: number;
  readonly ruleLibraryVersion: string;
  readonly referenceDataVersions: Readonly<Record<string, string>>;
  readonly head: ReportHead;
  readonly findings: readonly StoredFinding[];
  readonly evidence: readonly StoredEvidence[];
  readonly details: ReportBillDetailsInput;
  readonly marks?: Marks;
  readonly patientDeceased?: boolean;
  /** The dispute pack's letters, when it is asked for (BR11.3). */
  readonly disputeLetters?: readonly GeneratedLetter[];
}

type Content = ReportContent;
type FindingView = Content["findingsByCategory"]["folded"]["findings"][number];
type EvidenceView = FindingView["evidence"][number];

function referenceText(f: StoredFinding): string {
  const r = f.references[0];
  if (r.source === "bill-arithmetic") return TEXT.referenceArithmetic;
  if (r.source === "hospital-document") return TEXT.referenceDocument;
  if (r.version === "as-printed") return `${REFERENCE_NAMES[r.source]}: ${TEXT.referenceAsPrinted}`;
  return TEXT.referenceList(REFERENCE_NAMES[r.source], r.version);
}

/** The evidence of each finding, by finding ID, in stored order. */
function evidenceByFinding(evidence: readonly StoredEvidence[]): Map<string, StoredEvidence[]> {
  const map = new Map<string, StoredEvidence[]>();
  for (const e of evidence) map.set(e.findingId, [...(map.get(e.findingId) ?? []), e]);
  return map;
}

function evidenceViews(
  f: StoredFinding,
  lines: StoredEvidence[],
  index: LineIndex,
): EvidenceView[] {
  const reference = referenceText(f);
  if (lines.length === 0) {
    return [{ locationText: index.documentLocation(index.primaryDoc()), referenceText: reference }];
  }
  return lines.map((e) => {
    const line = index.line(e.lineId);
    return {
      lineId: e.lineId,
      locationText: index.locationOf(e.lineId) ?? TEXT.noDocumentLocation,
      ...(line ? { textAsRead: line.descriptionAsRead } : {}),
      amountText: formatRupees(e.share),
      referenceText: reference,
    };
  });
}

function findingView(
  f: StoredFinding,
  lines: StoredEvidence[],
  index: LineIndex,
  glosser: Glosser,
  marks: Marks,
): FindingView {
  const mark = marks[f.findingId]?.mark;
  return {
    findingId: f.findingId,
    plainName: f.plainName,
    checkIdText: f.checkIds[0],
    categoryText: f.category,
    classText: CLASS_LABELS[f.findingClass],
    confidenceText: CONFIDENCE_LABELS[f.confidence],
    amountText: formatRupees(f.affectedAmount),
    evidence: evidenceViews(f, lines, index),
    routeText: ROUTE_LABELS[f.route],
    explanation: glosser.from(f.explanation),
    observation: glosser.from(f.observation),
    potentialConcern: glosser.from(f.potentialConcern),
    followUpActions: f.followUpActions.map((a) => ({
      ask: glosser.from(a.ask),
      whomText: WHOM_LABELS[a.whom],
      ...(a.attach.length > 0 ? { attachText: TEXT.attach(a.attach) } : {}),
      ...(a.byWhen ? { byWhenText: a.byWhen } : {}),
    })),
    ...(mark ? { mark } : {}),
  };
}

/** What each read line is: its glossary explanation, else its standard description. */
function lineExplanation(text: string, standard: string | undefined, glosser: Glosser) {
  const lower = text.toLowerCase();
  const term = GLOSSARY.find((t) => t.forms.some((f) => lower.includes(f.toLowerCase())));
  if (term) return glosser.paragraph(`${term.term}: ${term.plainExplanation}`);
  return standard ? glosser.paragraph(standard) : undefined;
}

/** Builds the content of one revision (W4). */
export function assembleContent(input: AssembleInput): Content {
  const marks = input.marks ?? {};
  const bereaved = input.patientDeceased ?? false;
  const index = new LineIndex(input.details);
  const head = input.head;
  const full = head.purpose === "full";
  const findings = [...input.findings].sort(compareFindings);
  const byFinding = evidenceByFinding(input.evidence);
  const g = (id: string) => guidance(id, bereaved);

  const limitationsGloss = new Glosser();
  const limitations = [
    limitationsGloss.paragraph(g("limitations-reading")),
    limitationsGloss.paragraph(g("limitations-scope")),
  ];
  const disclaimerGloss = new Glosser();
  const disclaimers = REPORT_DISCLAIMERS.map((d) => disclaimerGloss.paragraph(d));
  const ladder = {
    steps: [...head.ladder],
    afterPaymentStatement: new Glosser().paragraph(g("after-payment")),
  };
  const tipsGloss = new Glosser();
  const tips = TIPS.map((t) => tipsGloss.paragraph(bereaved ? t.bereaved : t.text));
  const versions = {
    ruleLibraryVersion: input.ruleLibraryVersion,
    referenceDataVersions: { ...input.referenceDataVersions },
    contentVersion: CONTENT_VERSION,
    generatedAt: head.generatedAt,
    generatedAtText: formatIstDateTime(head.generatedAt),
  };
  const scope = new Glosser().paragraph(g("scope"));

  if (!full) {
    // R-08: nothing built from a first-look revision's findings.
    return {
      schemaVersion: 1,
      reportId: input.reportId,
      revision: input.revision,
      purpose: head.purpose,
      versions,
      limitations,
      summary: { state: "still-checking", scopeStatement: scope, topThree: [] },
      billBreakdown: { state: "still-checking", rows: [] },
      findingsByCategory: {
        state: "still-checking",
        groups: [],
        folded: { label: TEXT.foldedGroup(0), findings: [] },
      },
      lineAppendix: { state: "still-checking", rows: [] },
      checks: { state: "still-checking", performed: [], notRun: [] },
      nextSteps: { state: "still-checking", letters: [], ladder, nextTimeTips: tips },
      disclaimers,
      billingDeskSummary: {
        state: "still-checking",
        source: "top-three",
        heading: TEXT.deskHeading,
        pleaseCorrect: [],
        pleaseExplain: [],
        moreCount: 0,
      },
      checklist: { items: [], emptyText: TEXT.checklistEmpty },
    };
  }

  // ---------- summary ----------
  const b = head.breakdown;
  const top = topThree(findings, marks);
  const summaryGloss = new Glosser();
  const anyWithheld = !b.reassure && b.likelyErrors === 0 && b.worthAsking === 0;
  const headlineText = b.reassure
    ? g("no-findings")
    : anyWithheld
      ? g("no-findings-withheld")
      : `${g("headline-findings")}${top.length === 0 ? ` ${TEXT.topThreeEmpty}` : ""}`;
  const summary: Content["summary"] = {
    state: "ready",
    headline: summaryGloss.paragraph(headlineText),
    scopeStatement: summaryGloss.paragraph(g("scope")),
    topThree: top.map((f, i) => ({
      rank: i + 1,
      findingId: f.findingId,
      plainName: f.plainName,
      amountText: formatRupees(f.affectedAmount),
      whatToDo: summaryGloss.from(f.followUpActions[0].ask),
    })),
    reconciledTotalText: TEXT.reconciledTotal(formatRupees(head.reconciledTotal)),
  };

  // ---------- Bill Breakdown ----------
  const rows: Content["billBreakdown"]["rows"] = [
    {
      part: "likely-errors",
      label: BREAKDOWN_LABELS["likely-errors"],
      amountText: formatRupees(b.likelyErrors),
    },
    {
      part: "worth-asking",
      label: BREAKDOWN_LABELS["worth-asking"],
      amountText: formatRupees(b.worthAsking),
    },
    ...(b.totalRead && b.explained !== undefined
      ? [
          {
            part: "explained" as const,
            label: BREAKDOWN_LABELS.explained,
            amountText: formatRupees(b.explained),
          },
        ]
      : []),
    {
      part: "not-assessed",
      label: BREAKDOWN_LABELS["not-assessed"],
      amountText: formatRupees(b.notAssessed),
    },
  ];
  const messages: string[] = [];
  if (!b.totalRead) messages.push(g("total-not-read"));
  if (b.reassure) {
    messages.push(g("no-findings"));
    const notRun = head.checks.notRun.map((n) => n.label);
    if (notRun.length > 0) messages.push(`${g("not-run-reason")} ${notRun.join("; ")}.`);
  } else if (anyWithheld) {
    messages.push(g("no-findings-withheld"));
  }
  if (b.creditNote) messages.push(g("credit-note"));
  const billBreakdown: Content["billBreakdown"] = {
    state: "ready",
    totalRead: b.totalRead,
    ...(b.billTotal !== undefined ? { billTotal: b.billTotal } : {}),
    likelyErrors: b.likelyErrors,
    worthAsking: b.worthAsking,
    ...(b.explained !== undefined ? { explained: b.explained } : {}),
    notAssessed: b.notAssessed,
    rows,
    ...(messages.length > 0 ? { message: new Glosser().paragraph(messages.join(" ")) } : {}),
  };

  // ---------- findings by category ----------
  const findingsGloss = new Glosser();
  const shown = findings.filter((f) => !isFolded(f.confidence));
  const folded = findings.filter((f) => isFolded(f.confidence));
  const groups: Content["findingsByCategory"]["groups"] = [];
  for (const f of shown) {
    let group = groups.find((x) => x.category === f.category);
    if (!group) {
      group = { category: f.category, findings: [] };
      groups.push(group);
    }
    group.findings.push(
      findingView(f, byFinding.get(f.findingId) ?? [], index, findingsGloss, marks),
    );
  }
  const findingsByCategory: Content["findingsByCategory"] = {
    state: "ready",
    groups,
    folded: {
      label: TEXT.foldedGroup(folded.length),
      findings: folded.map((f) =>
        findingView(f, byFinding.get(f.findingId) ?? [], index, findingsGloss, marks),
      ),
    },
  };

  // ---------- line appendix ----------
  const refsByLine = new Map<string, string[]>();
  for (const f of findings) {
    for (const e of byFinding.get(f.findingId) ?? []) {
      refsByLine.set(e.lineId, [
        ...(refsByLine.get(e.lineId) ?? []),
        TEXT.findingRef(f.plainName, f.checkIds[0]),
      ]);
    }
  }
  const appendixGloss = new Glosser();
  const lineIds = index.ordered(input.details.lines.map((l) => l.lineId));
  const appendixRows: Content["lineAppendix"]["rows"] = lineIds.map((id) => {
    const line = index.line(id)!;
    const explanation = lineExplanation(
      line.descriptionAsRead,
      line.standardDescription,
      appendixGloss,
    );
    return {
      locationText: index.locationOf(id)!,
      textAsRead: line.descriptionAsRead,
      categoryText: line.category,
      amountText: formatRupees(line.netAmount),
      ...(explanation ? { explanation } : {}),
      findingRefs: (refsByLine.get(id) ?? []).slice(0, 100),
      unread: false,
    };
  });
  for (const u of input.details.unreadLines) {
    const doc = u.billDocumentId ? index.doc(u.billDocumentId) : undefined;
    appendixRows.push({
      locationText: `${index.documentLocation(doc)}, page ${u.page}`,
      categoryText: TEXT.unreadLine,
      findingRefs: [],
      unread: true,
    });
  }

  // ---------- next steps ----------
  const offers = letterOffers(findings, input.details.billStage, marks);
  const nextGloss = new Glosser();
  const nextSteps: Content["nextSteps"] = {
    state: "ready",
    letters: offers.map((type, i) => ({
      letterType: type,
      title: LETTER_TITLES[type],
      order: i + 1,
    })),
    ...(head.nppaPointer ? { nppaPointer: nextGloss.paragraph(g("nppa-pointer")) } : {}),
    ladder,
    nextTimeTips: tips,
    ...(head.complexNote ? { complexNote: nextGloss.paragraph(g("complex")) } : {}),
  };

  // ---------- Billing Desk Summary and checklist ----------
  const eligible = findings
    .filter(
      (f) =>
        marks[f.findingId]?.mark === "will-ask" &&
        f.kind === "finding" &&
        f.confidence !== "low" &&
        f.findingClass !== "explained",
    )
    .sort(compareRank);
  const source = eligible.length > 0 ? "will-ask" : "top-three";
  const deskAll = source === "will-ask" ? eligible : top;
  const desk = deskAll.slice(0, 8);
  const more = deskAll.length - desk.length;
  const billingDeskSummary: Content["billingDeskSummary"] = {
    state: "ready",
    source,
    heading: TEXT.deskHeading,
    pleaseCorrect: desk
      .filter((f) => f.findingClass === "likely-error")
      .map((f) => ({ findingId: f.findingId, text: f.deskSentence })),
    pleaseExplain: desk
      .filter((f) => f.findingClass === "worth-asking")
      .map((f) => ({ findingId: f.findingId, text: f.deskSentence })),
    moreCount: more,
    ...(more > 0 ? { moreText: TEXT.deskMore(more) } : {}),
    ...(source === "top-three" ? { chooseText: TEXT.deskChoose } : {}),
  };
  const willAsk = findings.filter((f) => marks[f.findingId]?.mark === "will-ask").sort(compareRank);
  const checklist: Content["checklist"] = {
    items: willAsk.map((f) => ({
      findingId: f.findingId,
      plainName: f.plainName,
      amountText: formatRupees(f.affectedAmount),
    })),
    ...(willAsk.length === 0 ? { emptyText: TEXT.checklistEmpty } : {}),
  };

  const content: Content = {
    schemaVersion: 1,
    reportId: input.reportId,
    revision: input.revision,
    purpose: head.purpose,
    versions,
    limitations,
    summary,
    billBreakdown,
    findingsByCategory,
    lineAppendix: { state: "ready", rows: appendixRows },
    checks: head.checks,
    nextSteps,
    disclaimers,
    billingDeskSummary,
    checklist,
  };
  if (input.disputeLetters) {
    content.disputePack = {
      evidenceIndex: findings.flatMap((f) =>
        evidenceViews(f, byFinding.get(f.findingId) ?? [], index),
      ),
      letters: [...input.disputeLetters],
      ladder,
    };
  }
  return content;
}
