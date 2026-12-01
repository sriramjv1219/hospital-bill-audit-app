import "server-only";
import type { BillStage, CaseConfirmationBody } from "@/contracts/types/shapes";
import type {
  BillLine,
  CaseField,
  CaseRecord,
  GateField,
  LineCorrection,
} from "@/units/bill-analysis/model/billModel";
import { GATE_FIELDS } from "@/units/bill-analysis/model/billModel";
import type { AnalysisSettings } from "@/units/bill-analysis/model/settings";
import {
  applyToLine,
  parseCorrection,
  refreshLine,
  type MatchContext,
} from "@/units/bill-analysis/builder/lineState";
import { lowLine } from "@/units/bill-analysis/parse/values";

/*
 * W2 step 12 and W3: re-applying the family's work (BR3.1, BR3.2, BR3.11, BR5.5 to BR5.7). Every
 * case confirmation and line correction is kept with the model and re-applied by key on a
 * rebuild; a correction whose line no longer exists is dropped.
 */

/** The kind of a gate field, which decides its low line (BR2.5). */
const GATE_KIND: Readonly<Record<GateField, "date" | "text">> = {
  hospitalName: "text",
  hospitalCity: "text",
  admissionDate: "date",
  dischargeDate: "date",
  treatmentType: "text",
  paymentMode: "text",
  insurerOrTpa: "text",
};

/** True while a case field is low and unconfirmed (BR2.5, BR2.6). */
export function isFieldLow(
  field: CaseField | undefined,
  kind: "date" | "text",
  settings: AnalysisSettings,
): boolean {
  if (!field || field.confirmed) return false;
  return field.value === undefined || field.confidence < lowLine(kind, settings);
}

/** True when a gate field is low and unconfirmed; an empty field does not count (BR3.11). */
export function anyGateFieldLow(
  caseRecord: Partial<CaseRecord>,
  settings: AnalysisSettings,
): boolean {
  return GATE_FIELDS.some((field) => isFieldLow(caseRecord[field], GATE_KIND[field], settings));
}

/**
 * Applies a case-details submission (W3; BR2.6, BR3.11): each submitted field is confirmed with
 * confidence 1, with source `read` when it equals the value as read, else `family`. The bill stage
 * is not a case field; the caller handles it.
 */
export function applyCaseFields<T extends Partial<CaseRecord>>(
  caseRecord: T,
  fields: CaseConfirmationBody,
): T {
  const next: T = { ...caseRecord };
  for (const field of GATE_FIELDS) {
    const value = fields[field];
    if (value === undefined) continue;
    const current = caseRecord[field];
    const same = current?.value === value && current.source !== "family";
    next[field] = {
      value,
      confidence: 1,
      source: same ? "read" : "family",
      ...(same && current?.sourceFileId ? { sourceFileId: current.sourceFileId } : {}),
      confirmed: true,
    } as T[typeof field];
  }
  return next;
}

/**
 * The bill stage a build uses (W2 step 10): a stage passed in that differs from the one the last
 * build was given is a newer answer from document-intake and wins; otherwise the family's own
 * last confirmed stage stands, else the stage passed in.
 */
export function resolveBillStage(
  passed: BillStage | undefined,
  lastPassed: BillStage | undefined,
  confirmed: BillStage | undefined,
): BillStage | undefined {
  if (passed !== undefined && passed !== lastPassed) return passed;
  return confirmed ?? passed;
}

/**
 * Re-applies the stored line corrections to freshly built lines by `lineKey` (BR3.2), oldest
 * first. A correction whose line is gone, or whose value no longer parses, is dropped. Returns the
 * lines and the corrections kept, each pointing at its line's current ID.
 */
export function reapplyCorrections(
  lines: BillLine[],
  corrections: readonly LineCorrection[],
  context: MatchContext,
  settings: AnalysisSettings,
): { lines: BillLine[]; kept: LineCorrection[] } {
  const byKey = new Map(lines.map((l, i) => [l.lineKey, i]));
  const kept: LineCorrection[] = [];
  const touched = new Set<number>();
  const familyCategory = new Set(
    corrections.filter((c) => c.field === "category").map((c) => c.lineKey),
  );
  const ordered = [...corrections].sort(
    (a, b) =>
      a.correctedAt.localeCompare(b.correctedAt) || a.correctionId.localeCompare(b.correctionId),
  );
  const out = [...lines];
  for (const correction of ordered) {
    const index = byKey.get(correction.lineKey);
    if (index === undefined) continue; // the line no longer exists: dropped (BR3.2)
    const parsed = parseCorrection(correction.field, correction.newValue);
    if (!parsed.ok) continue;
    out[index] = applyToLine(
      out[index],
      parsed.value,
      correction.newValue,
      correction.kind,
      context,
      familyCategory.has(correction.lineKey),
    );
    touched.add(index);
    kept.push({ ...correction, lineId: out[index].lineId });
  }
  for (const index of touched) out[index] = refreshLine(out[index], settings, true);
  return { lines: out, kept };
}
