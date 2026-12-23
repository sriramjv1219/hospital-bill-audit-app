import { PROVENANCE_FIELDS, REFERENCE_VALUES } from "@/contracts/shared/library/values";
import type { z } from "zod";
import type { ConvertReason } from "@/units/internal-ui/library/convert";
import { buildEdit, type Edit, type Operation } from "@/units/internal-ui/library/edits";
import { needsUnit, referenceFields } from "@/units/internal-ui/library/fields";
import { templateFields, templateFor } from "@/units/internal-ui/csv/template";

/*
 * One CSV row to one edit (internal-ui W6 step 3; security-design section 7; S6, S18; code-
 * generation Step 22). The empty-cell rules by operation: `add` leaves `beforeRevision` and `endOn`
 * empty; `replace` needs `beforeRevision` and leaves `endOn` empty; `end` needs both and leaves the
 * value, unit and provenance cells empty. Value cells convert by field type, list fields split on
 * `;`, dates DD/MM/YYYY become ISO and rupees become whole paise.
 */

/** One refused cell, or the line when `column` is absent. */
export interface CellProblem {
  readonly line: number;
  readonly column?: string;
  readonly reason: ConvertReason;
}

const OPERATIONS: readonly Operation[] = ["add", "replace", "end"];

/** The edit of data row `cells` on CSV line `line` (line 1 is the header). */
export function rowToEdit(
  list: string,
  cells: readonly string[],
  line: number,
): { ok: true; edit: Edit } | { ok: false; problems: CellProblem[] } {
  const header = templateFor(list);
  const cell = (name: string) => (cells[header.indexOf(name)] ?? "").trim();
  const problems: CellProblem[] = [];
  const operationText = cell("operation");
  if (!OPERATIONS.includes(operationText as Operation)) {
    return {
      ok: false,
      problems: [{ line, column: "operation", reason: operationText === "" ? "required" : "word" }],
    };
  }
  const operation = operationText as Operation;
  const itemKey = cell("itemKey");
  const valueNames = templateFields(list).map((f) => f.name);
  const mustBeEmpty =
    operation === "add"
      ? ["beforeRevision", "endOn"]
      : operation === "replace"
        ? ["endOn"]
        : [...valueNames, ...(needsUnit(list) ? ["unit"] : []), ...PROVENANCE_FIELDS];
  for (const name of mustBeEmpty) {
    if (cell(name) !== "") problems.push({ line, column: name, reason: "not-allowed" });
  }
  let beforeRevision: number | undefined;
  if (operation !== "add") {
    const text = cell("beforeRevision");
    if (text === "") problems.push({ line, column: "beforeRevision", reason: "required" });
    else if (!/^[1-9]\d{0,14}$/.test(text))
      problems.push({ line, column: "beforeRevision", reason: "whole" });
    else beforeRevision = Number(text);
  }
  if (problems.length > 0) return { ok: false, problems };
  const fields =
    list === "analysis-setting" ? referenceFields(list, itemKey) : referenceFields(list);
  const built = buildEdit(
    {
      targetType: "reference-item",
      list,
      fields,
      withUnit: needsUnit(list),
      flat: false,
      ...(list !== "analysis-setting"
        ? { valueSchema: (REFERENCE_VALUES as Record<string, z.ZodType>)[list] }
        : {}),
    },
    {
      operation,
      itemKey,
      ...(beforeRevision !== undefined ? { beforeRevision } : {}),
      endOn: cell("endOn"),
      values: Object.fromEntries(fields.map((f) => [f.name, cell(f.name)])),
      unit: cell("unit"),
      provenance: Object.fromEntries(PROVENANCE_FIELDS.map((name) => [name, cell(name)])),
    },
    ";",
  );
  if (!built.ok) {
    return {
      ok: false,
      problems: built.problems.map((p) => ({ line, column: p.field, reason: p.reason })),
    };
  }
  return { ok: true, edit: built.edit };
}
