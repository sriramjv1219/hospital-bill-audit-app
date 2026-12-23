import { PROVENANCE_FIELDS } from "@/contracts/shared/library/values";
import { needsUnit, referenceFields, type FieldSpec } from "@/units/internal-ui/library/fields";

/*
 * The CSV template of one reference list (internal-ui W6 step 3; security-design section 7;
 * code-generation Step 22): `itemKey`, `operation`, `beforeRevision`, `endOn`, one column per value
 * field of the list's CN-IU6 schema (`value` for the analysis settings, typed per row by its key),
 * `unit` for a list that needs one, then the four provenance columns.
 */
export const LEAD_COLUMNS = ["itemKey", "operation", "beforeRevision", "endOn"] as const;

/** The value fields of a list's template. */
export function templateFields(list: string): FieldSpec[] {
  if (list === "analysis-setting") return [{ name: "value", kind: "text", optional: false }];
  return referenceFields(list);
}

/** The header of a list's template. */
export function templateFor(list: string): string[] {
  return [
    ...LEAD_COLUMNS,
    ...templateFields(list).map((f) => f.name),
    ...(needsUnit(list) ? ["unit"] : []),
    ...PROVENANCE_FIELDS,
  ];
}

/** True when `header` is exactly the list's template, in order. */
export function headerMatches(list: string, header: readonly string[]): boolean {
  const want = templateFor(list);
  return header.length === want.length && want.every((name, i) => header[i]?.trim() === name);
}
