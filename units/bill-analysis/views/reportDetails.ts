import "server-only";
import { createHash } from "node:crypto";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { ReportBillDetailsInput } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { ReportBillDetailsInput as ReportBillDetailsSchema } from "@/contracts/server/schemas/reportContent";
import type { BillDocument, BillLine, BillModel } from "@/units/bill-analysis/model/billModel";
import type { BillModelRepository } from "@/units/bill-analysis/store/billModelRepository";

/*
 * The `reportDetails` view (C10, change note CN-20; findings-report BR3.1, BR5): what
 * findings-report needs to build a report: the bill documents, the bill's own figures, the
 * could-not-be-assessed amount and each line of the checked bills as read. The patient name,
 * UHID and the other identifiers are never in it (NFR8.4): the case record holds none of them,
 * and this view copies no reading header. Keys are opaque hashes, so no bill text is in a key.
 */

/** An opaque key of at most 40 characters for a bill-model key (no bill text in it). */
function opaqueKey(prefix: string, key: string): string {
  return `${prefix}${createHash("sha256").update(key, "utf8").digest("hex").slice(0, 32)}`;
}

/** The kind of a bill document as printed (entities.md BillDocumentRef). */
function kindOf(doc: BillDocument): ReportBillDetailsInput["billDocuments"][number]["kind"] {
  if (doc.isSummaryBill) return "summary-bill";
  switch (doc.role) {
    case "primary-hospital":
      return "final-bill";
    case "interim-hospital":
      return "interim-bill";
    case "pharmacy":
      return "pharmacy-bill";
    default:
      return "other-bill";
  }
}

/** Every line of the checked bills, in bill order then reading order, with its line number. */
function numberedLines(model: BillModel): { line: BillLine; lineNumber: number }[] {
  const order = new Map(
    model.billDocuments.filter((d) => d.checked).map((d, i) => [d.billDocumentId, i]),
  );
  const sorted = model.lines
    .filter((l) => order.has(l.billDocumentId))
    .sort(
      (a, b) => order.get(a.billDocumentId)! - order.get(b.billDocumentId)! || a.order - b.order,
    );
  const counters = new Map<string, number>();
  return sorted.map((line) => {
    const n = (counters.get(line.billDocumentId) ?? 0) + 1;
    counters.set(line.billDocumentId, n);
    return { line, lineNumber: n };
  });
}

/** The report details of a bill model (CN-20). */
export function reportDetailsOf(model: BillModel): ReportBillDetailsInput {
  const primary = model.billDocuments.find((d) => d.role === "primary-hospital");
  const checked = new Set(
    model.billDocuments.filter((d) => d.checked).map((d) => d.billDocumentId),
  );
  const advances = primary?.totals.advances?.value;
  const balance = primary?.totals.patientPayable?.value;
  const hospital = model.case.hospitalName?.value;
  return {
    ...(hospital ? { hospitalName: hospital.slice(0, 200) } : {}),
    ...(model.case.billStage ? { billStage: model.case.billStage } : {}),
    ...(model.case.caseTotal !== undefined ? { billTotal: model.case.caseTotal } : {}),
    ...(advances !== undefined ? { advancesPaid: advances } : {}),
    // A negative balance is money owed back; it is not printed as a balance due.
    ...(balance !== undefined && balance >= 0 ? { balanceDue: balance } : {}),
    unassessedAmount: model.case.unassessedAmount,
    billDocuments: model.billDocuments.map((doc) => ({
      billDocumentId: doc.billDocumentId,
      billKey: opaqueKey("bk_", doc.documentKey),
      kind: kindOf(doc),
      ...(doc.billNumber ? { billNumber: doc.billNumber.slice(0, 64) } : {}),
      ...(doc.billDate ? { billDate: doc.billDate } : {}),
      inCaseTotal: doc.inCaseTotal,
    })),
    lines: numberedLines(model).map(({ line, lineNumber }) => ({
      lineId: line.lineId,
      lineKey: opaqueKey("lk_", line.lineKey),
      billDocumentId: line.billDocumentId,
      page: line.sourcePage,
      lineNumber,
      descriptionAsRead: line.originalDescription,
      ...(line.standardDescription ? { standardDescription: line.standardDescription } : {}),
      ...(line.catalogueEntryId ? { catalogueEntryKey: line.catalogueEntryId } : {}),
      category: line.category,
      lineKind: line.lineKind,
      ...(line.serviceDate?.value ? { serviceDate: line.serviceDate.value } : {}),
      // A net amount that did not parse counts as ₹0 here; its line waits for the family.
      netAmount: line.netAmount.value ?? 0,
    })),
    unreadLines: model.unreadLines
      .filter((u) => u.billDocumentId !== undefined && checked.has(u.billDocumentId))
      .map((u) => ({
        ...(u.billDocumentId ? { billDocumentId: u.billDocumentId } : {}),
        page: u.sourcePage,
        reason: u.reason,
      })),
  };
}

/** `reportDetails`: `NOT_FOUND` when the session has no case; checked against the C10 schema. */
export async function reportDetails(
  repository: BillModelRepository,
  sessionId: SessionId,
): Promise<Result<ReportBillDetailsInput>> {
  const model = await repository.load(sessionId);
  if (!model.ok) return model;
  const parsed = ReportBillDetailsSchema.safeParse(reportDetailsOf(model.value));
  if (!parsed.success) return fail("INTERNAL", "report details do not fit the contract");
  return ok(parsed.data as ReportBillDetailsInput);
}
