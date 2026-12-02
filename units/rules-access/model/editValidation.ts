import "server-only";
import { LABELLING_KEY, type ItemType } from "@/units/rules-access/model/common";
import type { ItemEdit, Provenance } from "@/units/rules-access/model/library";
import { splitAfter, type ValueProblem } from "@/units/rules-access/model/values";

/** What a checked edit gives back: its problems, and the parts to store when there are none. */
export interface CheckedEdit {
  readonly problems: ValueProblem[];
  readonly provenance?: Provenance;
  readonly value?: Record<string, unknown>;
}

/** How strictly a change may touch checks (BR4.1, BR4.3). */
export interface EditRules {
  /** True only for a change of kind `promotion`: the one road to `live` (BR4.1, BR4.7). */
  readonly allowLive: boolean;
  /** True only for the declaration sync, which adds and retires check rows (BR4.2, BR4.3). */
  readonly declarationSync: boolean;
}

/** The ordinary rules: no move to live, no retirement of a check. */
export const ORDINARY_EDIT_RULES: EditRules = Object.freeze({
  allowLive: false,
  declarationSync: false,
});

/**
 * Checks one edit by itself (BR1.1 to BR1.8, BR2.3, BR4.1): its operation has the fields it needs
 * and none it must not have, its key and value have the shape of its kind, its provenance is
 * complete, and a check is never created or changed to `live` outside a promotion. It does not read
 * the library: whether the target exists and whether `beforeRevision` is current are checked by the
 * caller against the store.
 */
export function validateEdit(edit: ItemEdit, rules: EditRules = ORDINARY_EDIT_RULES): CheckedEdit {
  const problems: ValueProblem[] = [];
  const type: ItemType = edit.targetType;
  if (edit.operation === "add") {
    if (edit.after === undefined) problems.push({ field: "after", reason: "missing" });
    if (edit.beforeRevision !== undefined)
      problems.push({ field: "beforeRevision", reason: "not allowed on an add" });
    if (edit.endOn !== undefined)
      problems.push({ field: "endOn", reason: "not allowed on an add" });
  } else if (edit.operation === "replace") {
    if (edit.after === undefined) problems.push({ field: "after", reason: "missing" });
    if (edit.beforeRevision === undefined)
      problems.push({ field: "beforeRevision", reason: "missing" });
    if (edit.endOn !== undefined)
      problems.push({ field: "endOn", reason: "not allowed on a replace" });
  } else {
    if (edit.endOn === undefined) problems.push({ field: "endOn", reason: "missing" });
    if (edit.beforeRevision === undefined)
      problems.push({ field: "beforeRevision", reason: "missing" });
    if (edit.after !== undefined)
      problems.push({ field: "after", reason: "not allowed on an end" });
    if (type === "labelling-settings")
      problems.push({ field: "operation", reason: "labelling settings are only replaced" });
    if (type === "check" && !rules.declarationSync)
      problems.push({ field: "operation", reason: "a check is retired by the declaration sync" });
  }
  if (type === "labelling-settings" && edit.targetKey !== LABELLING_KEY) {
    problems.push({ field: "targetKey", reason: "labelling settings use the key settings" });
  }
  if (edit.after === undefined) return { problems };
  const split = splitAfter(type, edit.targetKey, edit.after);
  problems.push(...split.problems);
  if (type === "check" && split.value?.state === "live" && !rules.allowLive) {
    problems.push({ field: "state", reason: "a check goes live only through promotion" });
  }
  return {
    problems,
    ...(problems.length === 0 && split.provenance ? { provenance: split.provenance } : {}),
    ...(problems.length === 0 && split.value ? { value: split.value } : {}),
  };
}
