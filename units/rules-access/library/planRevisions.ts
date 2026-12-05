import "server-only";
import { itemRef } from "@/units/rules-access/model/common";
import {
  rulesForEdit,
  touchesRetiredCheck,
  validateEdit,
  type EditRules,
} from "@/units/rules-access/model/editValidation";
import type { ItemEdit, NewRevision, StoredRevision } from "@/units/rules-access/model/library";

/** Why a plan could not be made: the change is stale or no longer valid (BR3.2). */
export type ClosedReason = "item-changed-since" | "invalid-since";

/** The plan: the new revisions, or the reason the change must be closed as stale (BR3.2). */
export type Plan =
  | { readonly ok: true; readonly revisions: readonly NewRevision[] }
  | { readonly ok: false; readonly closedReason: ClosedReason; readonly reason: string };

/**
 * Turns the edits of a change set into the new revisions of its items (BR1.4, BR1.5, BR3.2):
 * an add is revision 1, a replace or an end is the highest revision plus 1. Every edit is checked
 * against the library as it stands now: its `beforeRevision` must still be the item's highest
 * revision, an add must name an item with no revision (`item-changed-since`), and its value must
 * still be valid (`invalid-since`). A check edit may stay live only when it keeps the same promotion
 * record (BR4.8; R-15), and a retired check is touched only by the declaration sync (BR4.3).
 * Nothing is written here.
 *
 * `highest` and `latest` come from the store, by `type|key`.
 */
export function planRevisions(
  edits: readonly ItemEdit[],
  highest: ReadonlyMap<string, number>,
  latest: ReadonlyMap<string, StoredRevision>,
  rules: EditRules,
): Plan {
  const revisions: NewRevision[] = [];
  for (const edit of edits) {
    const id = itemRef(edit.targetType, edit.targetKey);
    const top = highest.get(id) ?? 0;
    const expected = edit.operation === "add" ? 0 : (edit.beforeRevision ?? -1);
    if (top !== expected) {
      return {
        ok: false,
        closedReason: "item-changed-since",
        reason: "an item changed since the change was proposed",
      };
    }
    const previousRevision = latest.get(id);
    if (touchesRetiredCheck(edit, previousRevision, rules)) {
      return {
        ok: false,
        closedReason: "invalid-since",
        reason: "a retired check changes only through the declaration sync",
      };
    }
    const checked = validateEdit(edit, rulesForEdit(edit, previousRevision, rules));
    if (checked.problems.length > 0) {
      return { ok: false, closedReason: "invalid-since", reason: "an edit is no longer valid" };
    }
    if (edit.operation === "end") {
      const previous = latest.get(id);
      if (!previous || edit.endOn === undefined) {
        return {
          ok: false,
          closedReason: "invalid-since",
          reason: "an item to end no longer exists",
        };
      }
      revisions.push({
        itemType: edit.targetType,
        itemKey: edit.targetKey,
        revision: top + 1,
        value: previous.value,
        ended: true,
        source: previous.source,
        effectiveFrom: edit.endOn,
        owner: previous.owner,
        reviewDate: previous.reviewDate >= edit.endOn ? previous.reviewDate : edit.endOn,
      });
      continue;
    }
    if (!checked.provenance || !checked.value) {
      return { ok: false, closedReason: "invalid-since", reason: "an edit is no longer valid" };
    }
    revisions.push({
      itemType: edit.targetType,
      itemKey: edit.targetKey,
      revision: top + 1,
      value: checked.value,
      ended: false,
      source: checked.provenance.source,
      effectiveFrom: checked.provenance.effectiveFrom,
      owner: checked.provenance.owner,
      reviewDate: checked.provenance.reviewDate,
    });
  }
  return { ok: true, revisions };
}
