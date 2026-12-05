import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { PromotionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import {
  MAX_PROBLEMS,
  type ImportFailure,
  type ImportProblem,
} from "@/units/rules-access/import/launchImport";
import { parsesAfter } from "@/units/rules-access/library/publish";
import { planRevisions } from "@/units/rules-access/library/planRevisions";
import { itemRef } from "@/units/rules-access/model/common";
import {
  keepsLive,
  rulesForEdit,
  touchesRetiredCheck,
  validateEdit,
  type EditRules,
} from "@/units/rules-access/model/editValidation";
import type { ChangeWarning, ItemEdit, StoredRevision } from "@/units/rules-access/model/library";
import { isActiveAccount, type ChangeDeps } from "@/units/rules-access/changes/actor";

/** The reason `validateEdit` gives for a move to live outside a promotion (BR4.1). */
const LIVE_REASON = "a check goes live only through promotion";

/** A refused change set: a `Failure` with up to 100 failing edits by position (BR2.3). */
export type ChangeSetFailure = ImportFailure;

/**
 * Checks a whole change set before it is stored (W2 steps 2 to 5; BR1, BR2.2 to BR2.4, BR4.1,
 * BR4.3, BR4.8, BR5.11), against the library as it stands, without the library lock:
 *
 * - two edits on one target are refused (BR2.4);
 * - an add must name an item with no revision, a replace or an end its highest revision (BR2.3);
 * - every value and its provenance are checked (BR1.1 to BR1.8, BR4.4, BR4.9) and every owner must
 *   be an active staff account (BR1.2);
 * - an edit to a retired check is refused (BR4.3);
 * - a move to live, or an add in any state but shadow, is `PROMOTION_REQUIRED` (BR4.1), except a
 *   replace that keeps a live check live under the same promotion record, which is allowed and
 *   answered with a warning (BR4.8; R-15);
 * - the library with the change applied must still parse, today and with every scheduled revision
 *   in force (BR5.11), checked on a copy.
 *
 * A refusal lists up to 100 failing edits by position, key, field and reason, never a value.
 */
export async function checkChangeSet(
  deps: Pick<ChangeDeps, "store" | "accounts" | "now">,
  edits: readonly ItemEdit[],
  rules: EditRules,
): Promise<Result<{ warnings: ChangeWarning[] }> | ChangeSetFailure> {
  const problems: ImportProblem[] = [];
  let promotion = false;
  let unlisted = false;
  let onlyProvenance = true;
  const note = (position: number, key: string, field: string, reason: string) => {
    if (problems.length < MAX_PROBLEMS)
      problems.push({ position, key: key.slice(0, 80), field, reason });
  };

  const seen = new Set<string>();
  edits.forEach((edit, position) => {
    const id = itemRef(edit.targetType, edit.targetKey);
    if (seen.has(id)) {
      note(position, edit.targetKey, "targetKey", "two edits name the same item");
      onlyProvenance = false;
    }
    seen.add(id);
  });
  if (problems.length > 0) return refusal(problems, false, false, false);

  const refs = edits.map((e) => ({ itemType: e.targetType, itemKey: e.targetKey }));
  const read = await readItems(deps, refs);
  if (!read.ok) return read;
  const { highest, latest } = read.value;

  const owners = new Map<string, boolean>();
  const warnings: ChangeWarning[] = [];
  for (const [position, edit] of edits.entries()) {
    if (problems.length >= MAX_PROBLEMS) break;
    const id = itemRef(edit.targetType, edit.targetKey);
    const top = highest.get(id) ?? 0;
    const previous = latest.get(id);
    if (edit.operation === "add" ? top !== 0 : edit.beforeRevision !== top) {
      note(
        position,
        edit.targetKey,
        "beforeRevision",
        edit.operation === "add" ? "the item already exists" : "not the item's highest revision",
      );
      onlyProvenance = false;
      continue;
    }
    if (touchesRetiredCheck(edit, previous, rules)) {
      note(position, edit.targetKey, "targetKey", "the check is retired");
      onlyProvenance = false;
      continue;
    }
    if (
      edit.targetType === "check" &&
      edit.operation === "add" &&
      edit.after?.state !== undefined &&
      edit.after.state !== "shadow" &&
      !rules.allowLive
    ) {
      note(position, edit.targetKey, "state", "a new check starts in shadow");
      promotion = true;
      onlyProvenance = false;
      continue;
    }
    const checked = validateEdit(edit, rulesForEdit(edit, previous, rules));
    for (const p of checked.problems) {
      note(position, edit.targetKey, p.field, p.reason);
      promotion ||= p.reason === LIVE_REASON;
      unlisted ||= p.unlisted === true;
      onlyProvenance &&= p.missingProvenance === true;
    }
    if (checked.problems.length > 0) continue;
    if (checked.provenance) {
      const active = await isActiveAccount(deps, checked.provenance.owner, owners);
      if (!active.ok) return active;
      if (!active.value) {
        note(position, edit.targetKey, "owner", "not an active staff account");
        onlyProvenance = false;
        continue;
      }
    }
    if (keepsLive(edit, previous)) {
      warnings.push({
        code: "live-threshold-change",
        checkId: edit.targetKey as ChangeWarning["checkId"],
        promotionRecordId: previous?.value.promotionRecordId as PromotionId,
      });
    }
  }
  if (problems.length > 0) return refusal(problems, promotion, unlisted, onlyProvenance);

  const plan = planRevisions(edits, highest, latest, rules);
  if (!plan.ok) {
    note(0, "", "edits", plan.reason);
    return refusal(problems, false, false, false);
  }
  const version = await deps.store.latestVersion();
  if (!version.ok) return version;
  const parses = await parsesAfter(
    deps.store,
    version.value?.number ?? 0,
    plan.revisions,
    deps.now(),
  );
  if (!parses.ok) return parses;
  if (!parses.value) {
    note(0, "", "library", "the library after this change would not parse");
    return refusal(problems, false, false, false);
  }
  return ok({ warnings });
}

/**
 * The highest revision number and the latest revision of each item, read together in one short
 * transaction with no write, so the two always agree.
 */
async function readItems(
  deps: Pick<ChangeDeps, "store">,
  refs: readonly { itemType: StoredRevision["itemType"]; itemKey: string }[],
): Promise<
  Result<{ highest: ReadonlyMap<string, number>; latest: ReadonlyMap<string, StoredRevision> }>
> {
  return deps.store.withLibraryLock(async (tx) => {
    const highest = await tx.highestRevisions(refs);
    if (!highest.ok) return highest;
    const latest = await tx.latestRevisions(refs);
    if (!latest.ok) return latest;
    return ok({ highest: highest.value, latest: latest.value });
  });
}

function refusal(
  problems: ImportProblem[],
  promotion: boolean,
  unlisted: boolean,
  onlyProvenance: boolean,
): ChangeSetFailure {
  const code = promotion
    ? "PROMOTION_REQUIRED"
    : unlisted
      ? "UNLISTED_FIELD"
      : onlyProvenance && problems.length > 0
        ? "MISSING_PROVENANCE"
        : "VALIDATION_FAILED";
  return {
    ...fail(code, `the change was refused: ${problems.length} failing edit(s) listed`),
    problems,
  };
}
