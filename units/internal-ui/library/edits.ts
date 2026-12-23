import type { z } from "zod";
import {
  CatalogueEntryKey,
  PROVENANCE_FIELDS,
  ReferenceKey,
} from "@/contracts/shared/library/values";
import { StaffId } from "@/contracts/shared/library/ids";
import {
  convertField,
  dayMonthYearToIso,
  type FieldSpec,
} from "@/units/internal-ui/library/fields";
import type { ConvertReason } from "@/units/internal-ui/library/convert";

/*
 * One edit of a change set from typed text (internal-ui W6 steps 1 and 3; security-design section 7;
 * code-generation Steps 21 to 23). A reference item sends a nested `after` (value fields under
 * `value`, `unit` beside them, provenance at the top level); a catalogue entry or the labelling
 * settings send a flat `after` (value and provenance fields side by side). `end` sends only the end
 * date. The API checks everything again; these checks save a round trip.
 */

/** What the change set's targets are. */
export type TargetType = "reference-item" | "catalogue-entry" | "labelling-settings";

/** An edit's operation. */
export type Operation = "add" | "replace" | "end";

/** One edit as the API takes it. */
export interface Edit {
  readonly targetType: TargetType;
  readonly targetKey: string;
  readonly operation: Operation;
  readonly beforeRevision?: number;
  readonly after?: Record<string, unknown>;
  readonly endOn?: string;
}

/** The typed text of one edit. */
export interface EditText {
  readonly operation: Operation;
  /** The item's key: the part after `list/` for a reference item. */
  readonly itemKey: string;
  readonly beforeRevision?: number;
  /** DD/MM/YYYY. */
  readonly endOn?: string;
  readonly values: Readonly<Record<string, string>>;
  readonly unit?: string;
  /** source, effectiveFrom (DD/MM/YYYY), owner, reviewDate (DD/MM/YYYY). */
  readonly provenance: Readonly<Record<string, string>>;
}

/** One field that could not be read, by the field's name. */
export interface FieldProblem {
  readonly field: string;
  readonly reason: ConvertReason;
}

/** How to build the edits of one kind of item. */
export interface EditShape {
  readonly targetType: TargetType;
  /** The reference list (`list/<key>` target); absent for catalogue entries and settings. */
  readonly list?: string;
  readonly fields: readonly FieldSpec[];
  readonly withUnit: boolean;
  /** Provenance beside the value fields (catalogue, settings) or around `value` (reference). */
  readonly flat: boolean;
  /** The value's own schema (CN-IU6), run over the converted value for the checks between fields. */
  readonly valueSchema?: z.ZodType;
}

/** Builds the edit, or answers every field that could not be read. */
export function buildEdit(
  shape: EditShape,
  text: EditText,
  listSeparator: string | RegExp = /\r?\n/,
): { ok: true; edit: Edit } | { ok: false; problems: FieldProblem[] } {
  const problems: FieldProblem[] = [];
  const keyText = text.itemKey.trim();
  const keySchema = shape.targetType === "catalogue-entry" ? CatalogueEntryKey : ReferenceKey;
  if (shape.targetType !== "labelling-settings") {
    if (keyText === "") problems.push({ field: "itemKey", reason: "required" });
    else if (!keySchema.safeParse(keyText).success)
      problems.push({ field: "itemKey", reason: "key" });
  }
  const targetKey =
    shape.targetType === "labelling-settings"
      ? "settings"
      : shape.list
        ? `${shape.list}/${keyText}`
        : keyText;
  const needsBefore = text.operation !== "add";
  if (needsBefore && (text.beforeRevision === undefined || text.beforeRevision < 1)) {
    problems.push({ field: "beforeRevision", reason: "required" });
  }
  const base = {
    targetType: shape.targetType,
    targetKey,
    operation: text.operation,
    ...(needsBefore && text.beforeRevision !== undefined
      ? { beforeRevision: text.beforeRevision }
      : {}),
  };
  if (text.operation === "end") {
    const endOn = dayMonthYearToIso(text.endOn ?? "");
    if (!endOn.ok) problems.push({ field: "endOn", reason: endOn.reason });
    if (problems.length > 0) return { ok: false, problems };
    return { ok: true, edit: { ...base, endOn: endOn.ok ? endOn.value : "" } };
  }
  const value: Record<string, unknown> = {};
  for (const spec of shape.fields) {
    const converted = convertField(spec, text.values[spec.name] ?? "", listSeparator);
    if (!converted.ok) problems.push({ field: spec.name, reason: converted.reason });
    else if (converted.value !== undefined) value[spec.name] = converted.value;
  }
  if (shape.valueSchema && problems.length === 0) {
    const checked = shape.valueSchema.safeParse(value);
    if (!checked.success) {
      for (const issue of checked.error.issues) {
        const field = String(issue.path[0] ?? "value");
        if (!problems.some((p) => p.field === field)) problems.push({ field, reason: "value" });
      }
    }
  }
  const provenance: Record<string, string> = {};
  for (const name of PROVENANCE_FIELDS) {
    const raw = (text.provenance[name] ?? "").trim();
    if (raw === "") {
      problems.push({ field: name, reason: "required" });
      continue;
    }
    if (name === "effectiveFrom" || name === "reviewDate") {
      const iso = dayMonthYearToIso(raw);
      if (!iso.ok) problems.push({ field: name, reason: iso.reason });
      else provenance[name] = iso.value;
    } else if (name === "owner" && !StaffId.safeParse(raw).success) {
      problems.push({ field: name, reason: "value" });
    } else {
      provenance[name] = raw;
    }
  }
  if (
    provenance.effectiveFrom &&
    provenance.reviewDate &&
    provenance.reviewDate < provenance.effectiveFrom
  ) {
    problems.push({ field: "reviewDate", reason: "review-before" });
  }
  const unit = (text.unit ?? "").trim();
  if (shape.withUnit && unit === "") problems.push({ field: "unit", reason: "required" });
  if (problems.length > 0) return { ok: false, problems };
  const after = shape.flat
    ? { ...value, ...provenance }
    : { value, ...(unit !== "" ? { unit } : {}), ...provenance };
  return { ok: true, edit: { ...base, after } };
}

/** The UTF-8 size of a change-set body (security-design section 7). */
export function bodyBytes(body: unknown): number {
  return new TextEncoder().encode(JSON.stringify(body)).length;
}

/** The largest change-set body the route reads (`MAX_CHANGE_SET_BYTES`, 4 MiB). */
export const MAX_CHANGE_SET_BYTES = 4_194_304;
