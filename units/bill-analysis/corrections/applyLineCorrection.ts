import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { CorrectionId } from "@/contracts/types/ids";
import type { ApplyLineCorrectionInput } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import type { BillModel, ConsistencyIssueRecord } from "@/units/bill-analysis/model/billModel";
import type { CatalogueCache } from "@/units/bill-analysis/builder/catalogueCache";
import { arithmeticIssues, carryResolved } from "@/units/bill-analysis/builder/consistency";
import {
  applyToLine,
  currentText,
  parseCorrection,
  refreshLine,
  sameAsCurrent,
  type MatchContext,
} from "@/units/bill-analysis/builder/lineState";
import { EMPTY_INDEX } from "@/units/bill-analysis/builder/matching";
import { caseTotalOf, totalBasisOf, unassessedOf } from "@/units/bill-analysis/builder/totals";
import type { CorrectionDeps } from "@/units/bill-analysis/corrections/applyCaseConfirmation";

/** What a line correction is built with: the corrections' parts and the catalogue maps. */
export interface LineCorrectionDeps extends CorrectionDeps {
  /** The catalogue maps of the snapshot the model was built with, for re-matching (BR5.7). */
  readonly catalogues?: CatalogueCache;
}

const isoSeconds = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * Re-judges what a changed line affects (BR5.2, BR3.8): the possible-misread issues (an issue is
 * resolved once the values it names are confirmed), the line's unmatched-line issue, and each
 * checked bill's basis and unassessed amount with the case total.
 */
function rejudge(model: BillModel): BillModel {
  const { settings } = model;
  const tolerance = settings.calculationTolerancePaise;
  const documents = model.billDocuments.map((doc) => {
    const own = model.lines.filter((l) => l.billDocumentId === doc.billDocumentId);
    const unread = model.unreadLines.filter((u) => u.billDocumentId === doc.billDocumentId);
    return {
      ...doc,
      totalBasis:
        unread.length === 0 ? totalBasisOf(doc.totals, own, tolerance) : ("none" as const),
      unassessedAmount: doc.checked ? unassessedOf(doc.totals, own, unread, tolerance) : 0,
    };
  });
  const misreads = arithmeticIssues(documents, model.lines, model.unreadLines, settings);
  const previousMisreads = model.consistencyIssues.filter((i) => i.kind === "possible-misread");
  const stillUnmatched = new Set(
    model.lines.filter((l) => l.matchStatus === "unmatched").map((l) => l.lineId),
  );
  const others: ConsistencyIssueRecord[] = model.consistencyIssues
    .filter((i) => i.kind !== "possible-misread")
    .map((i) =>
      i.kind === "unmatched-line" && !i.lineIds.some((id) => stillUnmatched.has(id))
        ? { ...i, resolved: true }
        : i,
    );
  const caseId = model.case.caseId;
  const issues = [
    ...others,
    ...[...misreads, ...carryResolved(previousMisreads, misreads, model.lines)].map((i) => ({
      ...i,
      caseId,
    })),
  ];
  const caseTotal = caseTotalOf(documents);
  const restCase = { ...model.case } as Partial<BillModel["case"]>;
  delete restCase.caseTotal;
  return {
    ...model,
    billDocuments: documents,
    case: {
      ...(restCase as BillModel["case"]),
      ...(caseTotal !== undefined ? { caseTotal } : {}),
      unassessedAmount: documents.reduce((s, d) => s + (d.checked ? d.unassessedAmount : 0), 0),
    },
    consistencyIssues: issues,
  };
}

/**
 * W4, fixing or confirming a line (functional-spec.md section 6; BR5.5 to BR5.8). A line outside
 * the session's case is `NOT_FOUND`; a value that does not parse as the field's type is
 * `VALIDATION_FAILED` and changes nothing. A value equal to the current one is recorded as a
 * confirmation and confirms it; any other is a correction with the old and new value and the
 * time, sets the value confirmed and marks the line corrected by the family. A description fix
 * re-matches the line unless the family has set its category (when the snapshot's catalogue
 * maps are not held by this process, the match is left until the next rebuild, which re-applies
 * the fix and re-matches); a category fix keeps the family's category. The line's `toConfirm`
 * and confidence, the possible-misread issues naming it and the bill's unassessed amount are
 * judged again. The correction is kept with the model, so a rebuild re-applies it (BR3.1).
 */
export async function applyLineCorrection(
  deps: LineCorrectionDeps,
  input: ApplyLineCorrectionInput,
): Promise<Result<{ correctionId: CorrectionId }>> {
  const closed = await deps.store.isClosed(input.sessionId);
  if (!closed.ok) return closed;
  if (closed.value) return fail("SESSION_INVALID", "session deletion has started");
  const parsed = parseCorrection(input.field, input.newValue);
  if (!parsed.ok) return parsed;
  const now = deps.now ?? (() => new Date());
  return deps.repository.change(input.sessionId, async (model) => {
    if (!model) return fail("NOT_FOUND", "line not found");
    const index = model.lines.findIndex((l) => l.lineId === input.lineId);
    if (index < 0) return fail("NOT_FOUND", "line not found");
    const line = model.lines[index];
    const kind = sameAsCurrent(line, parsed.value) ? "confirmation" : "correction";
    const catalogue = deps.catalogues?.get(model.case.ruleLibraryVersion);
    const familySetCategory =
      input.field === "category" ||
      model.lineCorrections.some((c) => c.lineKey === line.lineKey && c.field === "category");
    const context: MatchContext | undefined = catalogue && {
      index: catalogue,
      ...(model.case.hospitalName?.value ? { hospital: model.case.hospitalName.value } : {}),
      evidence: model.implantEvidence,
      implantLineCount: model.lines.filter((l) => l.category === "Implants & Devices").length,
    };
    const changed = applyToLine(
      line,
      parsed.value,
      input.newValue,
      kind,
      context ?? { index: EMPTY_INDEX, evidence: model.implantEvidence, implantLineCount: 0 },
      familySetCategory || context === undefined,
    );
    const lines = [...model.lines];
    lines[index] = refreshLine(changed, model.settings, true);
    const correctionId = newId("CorrectionId");
    const correction = {
      correctionId,
      lineId: line.lineId,
      lineKey: line.lineKey,
      field: input.field,
      oldValue: currentText(line, input.field).slice(0, 2000),
      newValue: input.newValue,
      kind,
      correctedAt: isoSeconds(now()),
    } as const;
    const next = rejudge({
      ...model,
      lines,
      lineCorrections: [...model.lineCorrections, correction],
    });
    return ok({ model: next, value: { correctionId } });
  });
}
