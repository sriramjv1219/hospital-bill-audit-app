import "@/units/findings-report/boundary";
import type { BillDocumentId, LineId } from "@/contracts/types/ids";
import type { ReportBillDetailsInput } from "@/contracts/types/shapes";
import { formatCalendarDate } from "@/units/findings-report/format/dateTime";
import type { BillDocumentRef, LineDigest } from "@/units/findings-report/build/types";
import { TEXT } from "@/units/findings-report/wording/labels";

/*
 * The bill details as lookups (W1): each line by ID with its place in bill and reading order, and
 * each bill document by ID. Built once per build; every order the builders use comes from here, so
 * the same input always gives the same order (BR1.7).
 */
export class LineIndex {
  private readonly lines = new Map<LineId, { line: LineDigest; order: number }>();
  private readonly docs = new Map<BillDocumentId, { doc: BillDocumentRef; order: number }>();

  constructor(readonly details: ReportBillDetailsInput) {
    details.billDocuments.forEach((doc, order) =>
      this.docs.set(doc.billDocumentId, { doc, order }),
    );
    const sorted = [...details.lines].sort(
      (a, b) =>
        this.docOrder(a.billDocumentId) - this.docOrder(b.billDocumentId) ||
        a.page - b.page ||
        a.lineNumber - b.lineNumber,
    );
    sorted.forEach((line, order) => this.lines.set(line.lineId, { line, order }));
  }

  private docOrder(id: BillDocumentId): number {
    return this.docs.get(id)?.order ?? Number.MAX_SAFE_INTEGER;
  }

  has(lineId: LineId): boolean {
    return this.lines.has(lineId);
  }

  line(lineId: LineId): LineDigest | undefined {
    return this.lines.get(lineId)?.line;
  }

  /** The line's position in bill and reading order. */
  order(lineId: LineId): number {
    return this.lines.get(lineId)?.order ?? Number.MAX_SAFE_INTEGER;
  }

  /** Line IDs in bill and reading order, each once. */
  ordered(ids: Iterable<LineId>): LineId[] {
    return [...new Set(ids)].sort((a, b) => this.order(a) - this.order(b));
  }

  doc(id: BillDocumentId): BillDocumentRef | undefined {
    return this.docs.get(id)?.doc;
  }

  /** The bill the location of a document-level finding names: the first bill in the case total. */
  primaryDoc(): BillDocumentRef | undefined {
    return this.details.billDocuments.find((d) => d.inCaseTotal) ?? this.details.billDocuments[0];
  }

  /** A line's location, such as `Bill 4521, 12 Mar 2026, page 3, line 14` (BR12.4). */
  locationOf(lineId: LineId): string | undefined {
    const line = this.line(lineId);
    if (!line) return undefined;
    const doc = this.doc(line.billDocumentId);
    return TEXT.location(
      doc?.billNumber ?? TEXT.noBillNumber,
      doc?.billDate ? formatCalendarDate(doc.billDate) : undefined,
      line.page,
      line.lineNumber,
    );
  }

  /** A bill's location for a finding about the bill as a whole (BR12.4). */
  documentLocation(doc: BillDocumentRef | undefined): string {
    if (!doc) return TEXT.noDocumentLocation;
    return TEXT.documentLocation(
      doc.billNumber ?? TEXT.noBillNumber,
      doc.billDate ? formatCalendarDate(doc.billDate) : undefined,
    );
  }

  /** Whether the line is on a bill counted in the case total (BR5.3). */
  inCaseTotal(lineId: LineId): boolean {
    const line = this.line(lineId);
    return line !== undefined && this.doc(line.billDocumentId)?.inCaseTotal === true;
  }

  /** The net amounts of the read lines on bills counted in the case total (BR5.3). */
  readLinesTotal(): number {
    let total = 0;
    for (const { line } of this.lines.values()) {
      if (this.inCaseTotal(line.lineId)) total += line.netAmount;
    }
    return total;
  }

  /**
   * The sum of the positive read line amounts on bills counted in the case total (BR5.4
   * assertion). The breakdown counts flagged money on the same bills (code review R-03).
   */
  positiveLinesTotal(): number {
    let total = 0;
    for (const { line } of this.lines.values()) {
      if (this.inCaseTotal(line.lineId)) total += Math.max(0, line.netAmount);
    }
    return total;
  }
}
