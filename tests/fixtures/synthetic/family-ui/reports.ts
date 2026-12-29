// Synthetic report content, lines and letters for the family-ui report tests (code generation Steps
// 32 to 38). Every hospital, line and finding here is made up. The builders return the C1 types, so
// a change to the contract shape breaks these fixtures at type-check time.
import type {
  GeneratedLetter,
  LinesView,
  LineView,
  Paragraph,
  ReportContent,
} from "@/contracts/types/shapes";
import type { ReportFinding } from "@/units/family-ui/report/changeNotice";

/** A paragraph of one plain segment. */
export function para(text: string): Paragraph {
  return { segments: [{ text }] };
}

/** A synthetic finding ID: `fnd_` and 22 characters. */
export function findingId(n: number): ReportFinding["findingId"] {
  return `fnd_${String(n).padStart(22, "0")}` as ReportFinding["findingId"];
}

/** A synthetic line ID: `lin_` and 22 characters. */
export function lineId(n: number): LineView["lineId"] {
  return `lin_${String(n).padStart(22, "0")}` as LineView["lineId"];
}

/** One synthetic finding. */
export function finding(n: number, over: Partial<ReportFinding> = {}): ReportFinding {
  return {
    findingId: findingId(n),
    plainName: `Synthetic finding ${n}`,
    checkIdText: `chk_syn-${n}`,
    categoryText: "Room & Boarding",
    classText: "Likely error",
    confidenceText: "High",
    amountText: "₹4,000",
    evidence: [
      {
        lineId: lineId(n),
        locationText: `Bill SYN-1, page 1, line ${n}`,
        textAsRead: `ROOM RENT DAY ${n} (made up)`,
        amountText: "₹4,000",
        referenceText: "The bill's own dates",
      },
    ],
    routeText: "Ask the hospital",
    explanation: para(`What finding ${n} is about.`),
    observation: para(`What we noticed for finding ${n}.`),
    potentialConcern: para(`Why finding ${n} may be wrong.`),
    followUpActions: [
      {
        ask: para(`Ask about finding ${n}.`),
        whomText: "The billing desk",
        attachText: "The itemised bill",
        byWhenText: "Before you pay",
      },
    ],
    ...over,
  };
}

/** The options of a synthetic full report. */
export interface ReportOptions {
  readonly revision?: number;
  readonly purpose?: "full" | "first-look";
  readonly findings?: readonly ReportFinding[];
  readonly folded?: readonly ReportFinding[];
  readonly likelyErrors?: number;
  readonly worthAsking?: number;
  readonly waiting?: readonly string[];
  readonly stillChecking?: readonly (
    "summary" | "billBreakdown" | "findingsByCategory" | "lineAppendix" | "checks" | "nextSteps"
  )[];
  readonly deskStillChecking?: boolean;
}

/** A synthetic report with every part, ready unless `stillChecking` says otherwise. */
export function fullReport(options: ReportOptions = {}): ReportContent {
  const findings = options.findings ?? [finding(1), finding(2, { classText: "Worth asking" })];
  const folded = options.folded ?? [];
  const state = (part: string) =>
    (options.stillChecking as readonly string[] | undefined)?.includes(part)
      ? ("still-checking" as const)
      : ("ready" as const);
  const categories = [...new Set(findings.map((f) => f.categoryText))];
  return {
    schemaVersion: 1,
    reportId: "rep_0000000000000000000001" as ReportContent["reportId"],
    revision: options.revision ?? 1,
    purpose: options.purpose ?? "full",
    versions: {
      ruleLibraryVersion: "syn-rules-1",
      referenceDataVersions: { tariffs: "syn-ref-1" },
      contentVersion: "syn-text-1",
      generatedAt: "2026-11-07T05:30:00Z" as ReportContent["versions"]["generatedAt"],
      generatedAtText: "7 Nov 2026, 11:00 IST",
    },
    limitations: [para("This check reads only what the bill shows (made up).")],
    summary: {
      state: state("summary"),
      headline: para("We found 2 things worth raising (made up)."),
      scopeStatement: para("We checked 12 lines on 1 bill (made up)."),
      topThree: findings.slice(0, 3).map((f, i) => ({
        rank: i + 1,
        findingId: f.findingId,
        plainName: f.plainName,
        amountText: f.amountText,
        whatToDo: para(`Raise ${f.plainName} at the desk.`),
      })),
      reconciledTotalText: "The bill adds up to ₹48,000 (made up).",
    },
    billBreakdown: {
      state: state("billBreakdown"),
      totalRead: true,
      billTotal: 4_800_000,
      likelyErrors: options.likelyErrors ?? 400_000,
      worthAsking: options.worthAsking ?? 400_000,
      explained: 100_000,
      notAssessed: 3_900_000,
      rows: [
        { part: "likely-errors", label: "Likely errors", amountText: "₹4,000" },
        { part: "worth-asking", label: "Worth asking", amountText: "₹4,000" },
        { part: "explained", label: "Explained", amountText: "₹1,000" },
        { part: "not-assessed", label: "Not assessed", amountText: "₹39,000" },
      ],
    },
    findingsByCategory: {
      state: state("findingsByCategory"),
      groups: categories.map((category) => ({
        category: category as ReportContent["findingsByCategory"]["groups"][number]["category"],
        findings: findings.filter((f) => f.categoryText === category),
      })),
      folded: { label: `Other things you may ask about (${folded.length})`, findings: [...folded] },
    },
    lineAppendix: {
      state: state("lineAppendix"),
      rows: [
        {
          locationText: "Bill SYN-1, page 1, line 1",
          textAsRead: "ROOM RENT DAY 1 (made up)",
          categoryText: "Room & Boarding",
          amountText: "₹4,000",
          findingRefs: ["Synthetic finding 1 (chk_syn-1)"],
          unread: false,
        },
      ],
    },
    checks: {
      state: state("checks"),
      performed: ["Room days against the stay", "Repeated charges"],
      notRun: (options.waiting ?? []).length
        ? [
            {
              reason: "waiting-for-confirmation",
              label: "Could not run — waiting for your confirmation",
              checks: (options.waiting ?? []).map((plainName) => ({ plainName })),
            },
          ]
        : [],
    },
    nextSteps: {
      state: state("nextSteps"),
      letters: [
        { letterType: "billing-query-list", title: "Questions for the billing desk", order: 1 },
        { letterType: "itemised-bill-request", title: "Ask for an itemised bill", order: 2 },
      ],
      nppaPointer: para("Medicine prices are capped by the NPPA (made up)."),
      ladder: {
        steps: [
          {
            step: "billing-desk" as ReportContent["nextSteps"]["ladder"]["steps"][number]["step"],
            whoText: "The billing desk",
            deadlineText: "Ask before you pay",
          },
        ],
        afterPaymentStatement: para("You can still ask after paying (made up)."),
      },
      nextTimeTips: [para("Ask for an estimate before admission (made up).")],
      complexNote: para("Some points may need an adviser (made up)."),
    },
    disclaimers: [para("Information only. Not legal, medical or financial advice.")],
    billingDeskSummary: {
      state: options.deskStillChecking ? "still-checking" : "ready",
      source: "top-three",
      heading: "Points for the billing desk",
      pleaseCorrect: findings.slice(0, 1).map((f) => ({
        findingId: f.findingId,
        text: `Please correct: ${f.plainName}`,
      })),
      pleaseExplain: findings.slice(1, 2).map((f) => ({
        findingId: f.findingId,
        text: `Please explain: ${f.plainName}`,
      })),
      moreCount: 0,
      chooseText: "You can choose which points to raise.",
    },
    checklist: { items: [] },
  };
}

const sure = (value: string) => ({ value, confidence: 0.99, confirmed: false });

/** One synthetic bill line, ₹4,000 by default. */
export function billLine(n: number, over: Partial<Omit<LineView, "lineId">> = {}): LineView {
  return {
    lineId: lineId(n),
    sourcePage: 1,
    originalDescription: `SYN ITEM ${n} (made up)`,
    standardDescription: `Synthetic item ${n}`,
    category: "room",
    quantity: sure("1"),
    unitRate: sure("4000.00"),
    netAmount: sure("4000.00"),
    confirmed: false,
    toConfirm: false,
    correctedByUser: false,
    ...over,
  };
}

/** A synthetic lines answer; `toConfirm` follows the lines' own flags. */
export function linesOf(lines: readonly LineView[]): LinesView {
  return {
    lines: [...lines],
    unreadLines: [],
    toConfirm: lines.filter((l) => l.toConfirm).map((l) => l.lineId),
  };
}

/** `count` synthetic lines spread over pages of 25. */
export function manyLines(count: number): LineView[] {
  return Array.from({ length: count }, (_, i) =>
    billLine(i + 1, {
      sourcePage: Math.floor(i / 25) + 1,
      originalDescription: i % 50 === 7 ? `OXYGEN CHARGE ${i + 1}` : `SYN ITEM ${i + 1}`,
      correctedByUser: i % 100 === 3,
      toConfirm: i % 100 === 5,
      ...(i % 100 === 5 ? { heldBy: [{ field: "netAmount" as const, needsValue: false }] } : {}),
    }),
  );
}

/** A synthetic generated letter. */
export function letter(
  letterType: GeneratedLetter["letterType"] = "billing-query-list",
): GeneratedLetter {
  return {
    letterType,
    title: "Questions for the billing desk",
    body: "Dear billing desk,\nPlease explain the room charges (made up).",
    disclaimer: "This letter was prepared from your bill. Check it before you send it.",
    text: "Dear billing desk,\nPlease explain the room charges (made up).",
    contentVersion: "syn-text-1",
  };
}
