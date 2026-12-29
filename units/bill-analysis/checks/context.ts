import "server-only";
import { createHash } from "node:crypto";
import type { FileId } from "@/contracts/types/ids";
import type { CheckResult, LineRef, ReferenceUsed } from "@/contracts/types/shapes";
import { CHECK_REASONS_NOT_RUN } from "@/contracts/server/schemas/shapes";
import type {
  BillDocument,
  BillLine,
  BillModel,
  CaseField,
  UnreadLineRecord,
  ValueRead,
} from "@/units/bill-analysis/model/billModel";
import type {
  CatalogueEntryAsRead,
  ReferenceItems,
} from "@/units/bill-analysis/model/snapshotContent";
import type { AnalysisSettings } from "@/units/bill-analysis/model/settings";
import type { CheckCode } from "@/units/bill-analysis/checks/checkIds";
import { isFieldLow } from "@/units/bill-analysis/builder/reapply";
import { roundDiv } from "@/units/bill-analysis/builder/consistency";
import { calendarDaysInclusive } from "@/units/bill-analysis/parse/dates";
import {
  abbreviationMap,
  normaliseText,
  type Abbreviations,
} from "@/units/bill-analysis/parse/normalise";
import { isLow, type ValueKind } from "@/units/bill-analysis/parse/values";

/*
 * What every check reads and how it reports (W5 steps 4 and 5; BR6.4 to BR6.12). A check reads
 * only this context: the bill model's checked bills (unread lines and reference-only bills are
 * not lines of a checked bill, BR6.7), the snapshot's settings and reference lists, and the page
 * facts of the session's readings. It uses no clock, no random value and no outside call, and all
 * money arithmetic is on big integers, rounded once (BR6.11; NFR6.1). A check reports through an
 * `OutcomeBuilder`; it never writes wording, only keys, numbers and IDs (NFR17.1).
 */

/** A could-not-run reason (BR6.4). */
export type ReasonNotRun = (typeof CHECK_REASONS_NOT_RUN)[number];

/** Big-integer helpers. */
export const ZERO = BigInt(0);
export const big = (n: number) => BigInt(n);
export const abs = (n: bigint) => (n < ZERO ? -n : n);
export const maxBig = (a: bigint, b: bigint) => (a > b ? a : b);
export const toNumber = (n: bigint) => Number(n);

/** Code-point order, the same on every machine (BR6.11). */
export const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A quantity in thousandths of a unit, exactly (BR2.4; NFR6.1). */
export const thousandths = (quantity: number) => BigInt(Math.round(quantity * 1000));

/** round(quantity x paise), on big integers (contracts BR2.5). */
export function times(quantity: number, paise: bigint): bigint {
  return roundDiv(thousandths(quantity) * paise, BigInt(1000));
}

/**
 * A rate such as a GST rate in ten-thousandths, so `ceiling x (1 + rate)` stays exact; a rate
 * with more than four decimals is refused rather than rounded silently.
 */
export function tenThousandths(rate: number): bigint | undefined {
  const scaled = rate * 10_000;
  const rounded = Math.round(scaled);
  return Math.abs(scaled - rounded) < 1e-6 ? BigInt(rounded) : undefined;
}

/** The most items a list-valued fact holds; a count fact beside it gives the whole number. */
export const FACT_LIST_MAX = 40;

/**
 * A list as one fact value: its first `FACT_LIST_MAX` items, comma-separated, so no fact can
 * pass the 2,000 characters the stored result allows, whatever the bill holds (BR6.13). Each item
 * is a number, a date, an instant or a key of at most 40 characters.
 */
export function listFact(items: readonly (string | number | bigint)[]): string {
  return items
    .slice(0, FACT_LIST_MAX)
    .map((i) => String(i).slice(0, 40))
    .join(",");
}

/** A category as a key (`Room & Boarding` to `room-and-boarding`), for facts. */
export function categoryKey(category: string): string {
  return category
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** A value read, as a check may use it. */
export type Got<T> =
  | { readonly state: "ok"; readonly value: T }
  | { readonly state: "absent" }
  | { readonly state: "to-confirm" };

/** Page facts from the session's readings (DOC-02, and pages that could not be read; BR6.4). */
export interface PageFact {
  readonly fileId: FileId;
  readonly pageNumber: number;
  readonly state: "read" | "failed" | "unreadable";
  readonly pageOfPage?: { readonly current?: number; readonly total?: number };
}

/** What a check run reads (W5 step 2): the model, the snapshot's parts and the page facts. */
export interface CheckInput {
  readonly model: BillModel;
  readonly settings: AnalysisSettings;
  readonly catalogue: readonly CatalogueEntryAsRead[];
  readonly abbreviations: Readonly<Record<string, string>>;
  readonly referenceItems?: ReferenceItems;
  readonly referenceDataVersions: Readonly<Record<string, string>>;
  readonly pages: readonly PageFact[];
}

/** One result before its key is made (BR6.9, BR6.10). */
export interface ResultDraft {
  readonly key: readonly string[];
  readonly kind?: CheckResult["kind"];
  readonly suggestedClass: CheckResult["suggestedClass"];
  readonly confidence: CheckResult["confidence"];
  readonly whoToAsk?: CheckResult["whoToAsk"];
  readonly lines?: readonly BillLine[];
  readonly documents?: readonly FileId[];
  readonly billed?: bigint;
  readonly expected?: bigint;
  readonly affected?: bigint;
  readonly reference?: ReferenceUsed;
  readonly facts?: Readonly<Record<string, string | number | bigint>>;
  readonly settlingDocument?: string;
  /**
   * Each line's own part of the affected amount (C10, CN-20; BR3.1), computed the way the check
   * computes its affected amount. Left out, the affected amount is spread over the result's lines
   * in order, each up to its own net amount. `"none"` gives no shares: the whole amount is the
   * finding's unallocated difference (CAL-02, CAL-03; R-11).
   */
  readonly shares?: readonly (readonly [BillLine, bigint])[] | "none";
  /**
   * The lines whose values the check used without citing them (CN-FU7; family-ui security design
   * section 13), such as the reversals that cancelled a repeat. They are not shown with the result,
   * but a result reading a value still to confirm waits like one citing it.
   */
  readonly reads?: readonly BillLine[];
}

/**
 * The line shares of one result (C10, CN-20; R-11). A share is never below ₹0 nor above its line's
 * net amount, and the shares together never pass the affected amount; whatever is left is the
 * finding's unallocated difference, so no valid finding is withheld for a share above net.
 */
export function lineSharesOf(
  lines: readonly BillLine[],
  affected: bigint,
  shares: ResultDraft["shares"],
): Record<string, number> | undefined {
  if (shares === "none" || lines.length === 0) return undefined;
  const pairs = shares ?? lines.map((l) => [l, big(Math.max(0, l.netAmount.value ?? 0))] as const);
  const allowed = new Set(lines.map((l) => l.lineId));
  const out: Record<string, number> = {};
  let remaining = affected;
  for (const [line, wanted] of pairs) {
    if (!allowed.has(line.lineId) || line.lineId in out) continue;
    const net = big(Math.max(0, line.netAmount.value ?? 0));
    let share = wanted < ZERO ? ZERO : wanted > net ? net : wanted;
    if (share > remaining) share = remaining;
    remaining -= share;
    out[line.lineId] = toNumber(share);
  }
  return out;
}

/** Collects one check's results, the results that wait and the parts that could not run. */
export class OutcomeBuilder {
  readonly results: CheckResult[] = [];
  /** Candidate results dropped because a value they use is still to confirm (BR6.5). */
  awaiting = 0;
  /** Parts of the check that could not run, with why (BR6.4). */
  readonly notRun: { reason: ReasonNotRun; missingInput?: string }[] = [];
  /** A note for an outcome with nothing to judge, such as `no-package` (BR13.3). */
  note?: string;

  constructor(
    readonly code: CheckCode,
    private readonly context: CheckContext,
  ) {}

  /** Records that a part of the check could not run (BR6.4). */
  cannot(reason: ReasonNotRun, missingInput?: string): void {
    this.notRun.push({ reason, ...(missingInput ? { missingInput } : {}) });
  }

  /** Records a candidate result that waits for the family's confirmation (BR6.5). */
  wait(): void {
    this.awaiting += 1;
  }

  /**
   * Adds a result (BR6.9): its key from the check and what it is about, so a re-run keeps it. A
   * result that is not guidance and that cites, shares or reads a line still to confirm waits
   * instead (BR6.5 as changed by CN-FU7): no finding amount, line share, headline total or letter
   * then uses an unconfirmed value. Guidance has no amount and no shares, so it is added as before.
   */
  add(draft: ResultDraft): void {
    if ((draft.kind ?? "finding") !== "guidance" && usesHeldLine(draft)) {
      this.wait();
      return;
    }
    const lines = draft.lines ?? [];
    const docs = [
      ...new Set([...(draft.documents ?? []), ...lines.map((l) => this.context.fileOf(l))]),
    ].sort(byText);
    const facts: Record<string, string> = {};
    for (const [name, value] of Object.entries(draft.facts ?? {})) facts[name] = String(value);
    const kind = draft.kind ?? "finding";
    const billed = draft.billed;
    const expected = draft.expected;
    const difference =
      billed !== undefined && expected !== undefined ? abs(billed - expected) : undefined;
    const affected = kind === "guidance" ? ZERO : maxBig(draft.affected ?? ZERO, ZERO);
    const shown = uniqueLines(lines);
    const lineShares =
      kind === "guidance" ? undefined : lineSharesOf(shown, affected, draft.shares);
    this.results.push({
      resultKey: resultKey(this.code, draft.key),
      kind,
      suggestedClass: draft.suggestedClass,
      confidence: draft.confidence,
      whoToAsk: draft.whoToAsk ?? "ask-the-hospital",
      lineRefs: shown.map((l) => this.context.lineRef(l)),
      documentRefs: docs,
      ...(billed !== undefined ? { billed: toNumber(billed) } : {}),
      ...(expected !== undefined ? { expected: toNumber(expected) } : {}),
      ...(difference !== undefined ? { difference: toNumber(difference) } : {}),
      affectedAmount: toNumber(affected),
      ...(draft.reference ? { reference: draft.reference } : {}),
      facts,
      ...(draft.settlingDocument ? { settlingDocument: draft.settlingDocument } : {}),
      ...(lineShares ? { lineShares: lineShares as CheckResult["lineShares"] } : {}),
    });
  }
}

/** True when a line a result cites, shares or reads is still to confirm (CN-FU7). */
function usesHeldLine(draft: ResultDraft): boolean {
  const shared = draft.shares === undefined || draft.shares === "none" ? [] : draft.shares;
  return (
    (draft.lines ?? []).some((l) => l.toConfirm) ||
    shared.some(([l]) => l.toConfirm) ||
    (draft.reads ?? []).some((l) => l.toConfirm)
  );
}

/** Each line once, in model order (BR6.10: no line counted twice within one result). */
function uniqueLines(lines: readonly BillLine[]): BillLine[] {
  const seen = new Set<string>();
  return [...lines]
    .sort((a, b) => a.order - b.order || byText(a.lineKey, b.lineKey))
    .filter((l) => (seen.has(l.lineId) ? false : (seen.add(l.lineId), true)));
}

/**
 * A result's key (BR6.11; entities.md CheckResult `resultKey`): the check code and a SHA-256 over
 * the keys of the lines or documents it is about, so the same input gives the same key and no
 * bill text appears in it. findings-report keeps marks and ratings across re-runs by this key.
 */
export function resultKey(code: CheckCode, parts: readonly string[]): string {
  const digest = createHash("sha256").update(parts.join("\n"), "utf8").digest("hex");
  return `${code}:${digest.slice(0, 32)}`;
}

/** The stay as the checks count it (BR9.1): calendar days including both ends. */
export type Stay =
  | {
      readonly state: "ok";
      readonly from: string;
      readonly to: string;
      readonly days: number;
      readonly stillInHospital: boolean;
    }
  | { readonly state: "to-confirm" }
  | { readonly state: "missing"; readonly missingInput: string };

const DAY_UNIT = /\b(?:day|days|bed day|bed days|per day|daily)\b/;

/**
 * The context of one check run (W5): the checked bills and their lines in order, lookups built
 * once per run (security-design.md section 9), and the shared rules every check applies.
 */
export class CheckContext {
  readonly settings: AnalysisSettings;
  readonly model: BillModel;
  readonly refs?: ReferenceItems;
  readonly versions: Readonly<Record<string, string>>;
  readonly pages: readonly PageFact[];
  /** The checked bills, in intake order (BR6.7). */
  readonly checkedDocs: readonly BillDocument[];
  readonly primary?: BillDocument;
  private readonly linesByDoc = new Map<string, BillLine[]>();
  private readonly unreadByDoc = new Map<string, UnreadLineRecord[]>();
  private readonly entries = new Map<string, CatalogueEntryAsRead>();
  private readonly abbreviations: Abbreviations;

  constructor(input: CheckInput) {
    this.model = input.model;
    this.settings = input.settings;
    if (input.referenceItems) this.refs = input.referenceItems;
    this.versions = input.referenceDataVersions;
    this.pages = input.pages;
    this.checkedDocs = input.model.billDocuments.filter((d) => d.checked);
    this.primary = input.model.billDocuments.find((d) => d.role === "primary-hospital");
    for (const line of [...input.model.lines].sort((a, b) => a.order - b.order)) {
      const list = this.linesByDoc.get(line.billDocumentId) ?? [];
      list.push(line);
      this.linesByDoc.set(line.billDocumentId, list);
    }
    for (const unread of input.model.unreadLines) {
      if (!unread.billDocumentId) continue;
      const list = this.unreadByDoc.get(unread.billDocumentId) ?? [];
      list.push(unread);
      this.unreadByDoc.set(unread.billDocumentId, list);
    }
    for (const entry of input.catalogue) this.entries.set(entry.entryId, entry);
    this.abbreviations = abbreviationMap(input.abbreviations);
  }

  /** Every line of a bill document, in order (any document, for reference reads such as DUP-07). */
  linesOf(doc: BillDocument): readonly BillLine[] {
    return this.linesByDoc.get(doc.billDocumentId) ?? [];
  }

  /** The charge lines of a bill document (no reversal, round-off or carry-in line). */
  chargesOf(doc: BillDocument): BillLine[] {
    return this.linesOf(doc).filter((l) => l.lineKind === "charge");
  }

  /** Every charge line of the checked bills, in bill then line order (BR6.7). */
  checkedCharges(): BillLine[] {
    return this.checkedDocs.flatMap((d) => this.chargesOf(d));
  }

  /** The unread lines of a bill document (BR3.8). */
  unreadOf(doc: BillDocument): readonly UnreadLineRecord[] {
    return this.unreadByDoc.get(doc.billDocumentId) ?? [];
  }

  /** True when a page of the document's files failed or was unreadable (BR6.4 page-unreadable). */
  hasUnreadablePage(doc: BillDocument): boolean {
    const files = new Set<string>(doc.fileIds);
    return this.pages.some((p) => files.has(p.fileId) && p.state !== "read");
  }

  /** True when any page of the session failed or was unreadable. */
  anyUnreadablePage(): boolean {
    return this.pages.some((p) => p.state !== "read");
  }

  /** The catalogue entry a line matched, if any. */
  entryOf(line: BillLine): CatalogueEntryAsRead | undefined {
    return line.catalogueEntryId ? this.entries.get(line.catalogueEntryId) : undefined;
  }

  /** Text normalised the way the bill model compares it (BR4.4). */
  normalise(text: string): string {
    return normaliseText(text, this.abbreviations);
  }

  /** A line's description as it is compared: the family's fix if any, normalised. */
  descriptionOf(line: BillLine): string {
    return this.normalise(line.familyDescription ?? line.originalDescription);
  }

  /** What identifies a line's item: its catalogue entry, else its normalised description. */
  itemOf(line: BillLine): string {
    return line.catalogueEntryId
      ? `entry:${line.catalogueEntryId}`
      : `text:${this.descriptionOf(line)}`;
  }

  /** True while a line's description is low and unconfirmed (BR2.7). */
  descriptionLow(line: BillLine): boolean {
    if (line.descriptionConfirmed || line.familyDescription) return false;
    return line.descriptionConfidence < this.settings.lowConfidenceText;
  }

  /** A value as a check may use it: settled, absent, or still to confirm (BR6.5). */
  get<T>(value: ValueRead<T> | undefined, kind: ValueKind): Got<T> {
    if (!value) return { state: "absent" };
    if (isLow(value, kind, this.settings)) return { state: "to-confirm" };
    return value.value === undefined ? { state: "absent" } : { state: "ok", value: value.value };
  }

  /**
   * The state of the values one comparison uses (BR6.5): `absent` when one is not printed,
   * `unparsed` when one is printed but did not parse (it waits for the family), `to-confirm` when
   * one is low and unconfirmed, else `ok`. A comparison on `unparsed` or `to-confirm` values may
   * be computed to see whether it would find something, but such a result always waits.
   */
  uses(
    values: readonly (readonly [ValueRead<unknown> | undefined, ValueKind])[],
  ): "ok" | "absent" | "unparsed" | "to-confirm" {
    if (values.some(([v]) => v === undefined)) return "absent";
    if (values.some(([v]) => v!.value === undefined)) return "unparsed";
    if (values.some(([v, kind]) => isLow(v!, kind, this.settings))) return "to-confirm";
    return "ok";
  }

  /** A case date as a check may use it (BR3.11). */
  caseDate(field: CaseField | undefined): Got<string> {
    if (!field || field.value === undefined) return { state: "absent" };
    if (isFieldLow(field, "date", this.settings)) return { state: "to-confirm" };
    return { state: "ok", value: field.value };
  }

  /** The file a line was read from. */
  fileOf(line: BillLine): FileId {
    return line.sourceFileId;
  }

  /** A line as a result cites it, with page and position (BR6.9; NFR5.1). */
  lineRef(line: BillLine): LineRef {
    return {
      lineId: line.lineId,
      billDocumentId: line.billDocumentId,
      page: line.sourcePage,
      position: line.sourcePosition,
    };
  }

  /** The calculation tolerance and the price tolerance (BR6.8). */
  get calculationTolerance(): bigint {
    return big(this.settings.calculationTolerancePaise);
  }
  get priceTolerance(): bigint {
    return big(this.settings.priceTolerancePaise);
  }

  /** A reference-data version from the snapshot, `unversioned` when it publishes none. */
  version(list: string): string {
    return this.versions[list] ?? "unversioned";
  }

  /**
   * The days of stay (BR9.1): calendar days including the admission and discharge days. Still in
   * hospital, or with no discharge date, the stay runs to the primary bill's date (BR9.2).
   */
  stay(): Stay {
    const admission = this.caseDate(this.model.case.admissionDate);
    if (admission.state === "to-confirm") return { state: "to-confirm" };
    if (admission.state === "absent") return { state: "missing", missingInput: "admission-date" };
    const stillIn = this.model.case.billStage === "still-in-hospital";
    const discharge = stillIn
      ? ({ state: "absent" } as const)
      : this.caseDate(this.model.case.dischargeDate);
    if (discharge.state === "to-confirm") return { state: "to-confirm" };
    if (discharge.state === "ok") {
      return {
        state: "ok",
        from: admission.value,
        to: discharge.value,
        days: calendarDaysInclusive(admission.value, discharge.value),
        stillInHospital: false,
      };
    }
    const billDate = this.primary?.billDate;
    if (!billDate) return { state: "missing", missingInput: "discharge-date" };
    return {
      state: "ok",
      from: admission.value,
      to: billDate,
      days: calendarDaysInclusive(admission.value, billDate),
      stillInHospital: true,
    };
  }

  /** True for a room or ICU bed-day line (BR9.2). */
  isBedLine(line: BillLine): boolean {
    return (
      line.lineKind === "charge" &&
      (line.category === "Room & Boarding" || line.category === "ICU/HDU")
    );
  }

  /** True when a line's printed unit is a day (BR9.2). */
  hasDayUnit(line: BillLine): boolean {
    return line.unit !== undefined && DAY_UNIT.test(this.normalise(line.unit));
  }
}
