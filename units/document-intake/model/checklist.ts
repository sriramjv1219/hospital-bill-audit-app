// The document checklist table and its items (W13 step 2; BR10.1 to BR10.4; code-generation
// Step 54). Pure: no I/O. Items are codes: the document types plus `itemised-bill` and the two
// pairs `estimate-or-package-letter` and `implant-invoice-or-sticker` (CN-DI2). An item is present
// when a file of its type is in the session and is not removed or refused, released files
// included (BR10.2). After a summary-only bill the itemised bill is missing until a final or
// interim bill that is not summary-only is present (BR10.3). The bill's contents never turn an
// optional item into a missing one (BR10.4): only the session's files and the bill model's
// summary-bill list are read here.
import "@/units/document-intake/boundary";
import type { FileId } from "@/contracts/types/ids";
import type { BillStage, ChecklistItemCode, DocumentType } from "@/contracts/types/shapes";
import { CHECKLIST_ITEM_CODES } from "@/contracts/server/schemas/shapes";
import type { IntakeFile } from "@/units/document-intake/model/records";

/** One stage's row of the table (BR10.1). */
export interface ChecklistRow {
  /** Missing until uploaded. */
  readonly missing: readonly ChecklistItemCode[];
  /** Asked for "if you received any". */
  readonly optional: readonly ChecklistItemCode[];
}

/** The fixed table per bill stage (BR10.1; functional-spec "Checklist table"). */
export const CHECKLIST_TABLE: Readonly<Record<BillStage, ChecklistRow>> = Object.freeze({
  "still-in-hospital": {
    missing: ["interim-bill"],
    optional: ["pharmacy-bill", "estimate-or-package-letter", "payment-receipt"],
  },
  "at-discharge": {
    missing: ["final-bill", "discharge-summary"],
    optional: [
      "interim-bill",
      "pharmacy-bill",
      "implant-invoice-or-sticker",
      "estimate-or-package-letter",
      "payment-receipt",
    ],
  },
  "already-paid": {
    missing: ["final-bill", "discharge-summary", "payment-receipt"],
    optional: [
      "interim-bill",
      "pharmacy-bill",
      "implant-invoice-or-sticker",
      "estimate-or-package-letter",
    ],
  },
});

/** The pair a type belongs to, if any (BR10.2). */
const PAIR_OF: Partial<Record<DocumentType, ChecklistItemCode>> = {
  estimate: "estimate-or-package-letter",
  "package-letter": "estimate-or-package-letter",
  "implant-invoice": "implant-invoice-or-sticker",
  "implant-sticker": "implant-invoice-or-sticker",
};

/** The bill types an itemised bill can be (BR10.3). */
const ITEMISED_TYPES: readonly DocumentType[] = ["final-bill", "interim-bill"];

/** True when a file counts for the checklist: in the session and not removed or refused (BR10.2). */
export function countsForChecklist(file: Pick<IntakeFile, "uploadState">): boolean {
  return file.uploadState !== "removed" && file.uploadState !== "refused";
}

/** The item codes a set of present types makes present: each type, and its pair (BR10.2). */
export function presentItems(types: Iterable<DocumentType>): Set<ChecklistItemCode> {
  const present = new Set<ChecklistItemCode>();
  for (const type of types) {
    present.add(type);
    const pair = PAIR_OF[type];
    if (pair) present.add(pair);
  }
  return present;
}

/** True when the itemised bill is to be asked for (BR10.3). */
export function needsItemisedBill(
  files: readonly Pick<IntakeFile, "fileId" | "uploadState" | "documentType">[],
  summaryBillFileIds: readonly FileId[],
): boolean {
  if (summaryBillFileIds.length === 0) return false;
  const summary = new Set(summaryBillFileIds);
  return !files.some(
    (f) =>
      countsForChecklist(f) && ITEMISED_TYPES.includes(f.documentType) && !summary.has(f.fileId),
  );
}

/** The checklist's three lists, in the order of the item codes. */
export interface ChecklistItems {
  readonly present: ChecklistItemCode[];
  readonly missing: ChecklistItemCode[];
  readonly optional: ChecklistItemCode[];
}

const inCodeOrder = (codes: Iterable<ChecklistItemCode>): ChecklistItemCode[] => {
  const set = new Set(codes);
  return CHECKLIST_ITEM_CODES.filter((c) => set.has(c));
};

/**
 * W13 step 2: present, missing and optional for a stage (BR10.1 to BR10.3). With no stage the
 * lists are empty: the stage question is still pending (W13 step 1).
 */
export function checklistItems(
  stage: BillStage | undefined,
  files: readonly Pick<IntakeFile, "fileId" | "uploadState" | "documentType">[],
  summaryBillFileIds: readonly FileId[],
): ChecklistItems {
  if (!stage) return { present: [], missing: [], optional: [] };
  const present = presentItems(files.filter(countsForChecklist).map((f) => f.documentType));
  const row = CHECKLIST_TABLE[stage];
  const missing = row.missing.filter((c) => !present.has(c));
  if (needsItemisedBill(files, summaryBillFileIds)) missing.push("itemised-bill");
  return {
    present: inCodeOrder(present),
    missing: inCodeOrder(missing),
    optional: inCodeOrder(row.optional.filter((c) => !present.has(c))),
  };
}
