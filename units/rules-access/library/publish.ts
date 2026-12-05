import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { ChangeId, StaffId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { canonicalJson, sha256Hex } from "@/units/rules-access/library/canonicalJson";
import { buildContent } from "@/units/rules-access/library/snapshotBuilder";
import { pickInForce } from "@/units/rules-access/library/inForce";
import { planRevisions } from "@/units/rules-access/library/planRevisions";
import { formatLabel, istDay } from "@/units/rules-access/library/time";
import type { EditRules } from "@/units/rules-access/model/editValidation";
import type { NewRevision, RuleChange } from "@/units/rules-access/model/library";
import type { LibraryTx, RulesAccessStore } from "@/units/rules-access/store/store";

/** What approving one change takes. */
export interface PublishInput {
  readonly changeId: ChangeId;
  readonly approvedBy: StaffId;
  /** Required when the approver proposed the change (BR3.3). */
  readonly selfApprovalReason?: string;
  readonly now: Date;
}

/** What a publish wrote: the version number, its label and when it was published. */
export interface Published {
  readonly number: number;
  readonly label: string;
  readonly publishedAt: string;
}

/**
 * Hooks around one publish, all run inside its transaction (so a failure in any of them applies
 * nothing). `check` runs on the stored change before anything is planned and leaves it proposed when
 * it fails; `stillValid` answers a reason to close the change as stale; `afterApply` writes what
 * belongs with the version (a promotion record, NFR4.1).
 */
export interface PublishHooks {
  check?(tx: LibraryTx, change: RuleChange): Promise<Result<void>>;
  stillValid?(
    tx: LibraryTx,
    change: RuleChange,
  ): Promise<Result<{ reason: string; closedReason: "invalid-since" } | undefined>>;
  afterApply?(
    tx: LibraryTx,
    change: RuleChange,
    published: Published,
    revisions: readonly NewRevision[],
  ): Promise<Result<void>>;
}

/**
 * BR5.11: whether the library as it stands at version `upTo`, plus `revisions` (written as the next
 * version), still gives snapshot content the readers can parse, today and once every scheduled
 * revision is in force. Reads only; used by a proposal (on a copy) and inside an approval.
 */
export async function parsesAfter(
  reader: Pick<LibraryTx, "snapshotRows">,
  upTo: number,
  revisions: readonly NewRevision[],
  now: Date,
): Promise<Result<boolean>> {
  for (const day of [istDay(now), FAR_DAY]) {
    const current = await reader.snapshotRows(upTo, day);
    if (!current.ok) return current;
    const rows = [
      ...current.value.rows,
      ...revisions
        .filter((r) => r.effectiveFrom <= day)
        .map((r) => ({ ...r, libraryVersion: upTo + 1 })),
    ];
    if (!buildContent(pickInForce(rows)).ok) return ok(false);
  }
  return ok(true);
}

/** The far day used to check the library as it will stand once every scheduled revision applies. */
const FAR_DAY = "9999-12-31";

/**
 * Applies one proposed change as one library version in one transaction (W3 steps 4 and 5; BR2.5,
 * BR3.2, BR3.5, BR5.1, BR5.11): under the library lock it re-checks every edit against the
 * library as it stands, writes the new revisions with the next version number, the version with its
 * chain hash, and closes the change as approved. If an item moved on or an edit is no longer valid,
 * nothing is applied, the change is closed as stale and the answer is `NOT_APPROVED` (BR3.2).
 *
 * This is the write behind both the builder's set-up command (Bolt 11) and `approveChange`
 * (Bolt 13, which adds the role and step-up checks around it).
 */
export async function publishChange(
  store: RulesAccessStore,
  input: PublishInput,
  rules: EditRules,
  hooks: PublishHooks = {},
): Promise<Result<Published>> {
  return store.withLibraryLock((tx) => publishInTx(tx, input, rules, hooks));
}

/**
 * The body of {@link publishChange} for a caller that already holds the library lock (the
 * declaration sync, which proposes and approves its change in one transaction, R-21).
 */
export async function publishInTx(
  tx: LibraryTx,
  input: PublishInput,
  rules: EditRules,
  hooks: PublishHooks = {},
): Promise<Result<Published>> {
  const found = await tx.getChange(input.changeId);
  if (!found.ok) return found;
  const change = found.value;
  if (!change) return fail("NOT_FOUND", "no such change");
  if (change.status !== "proposed") return fail("NOT_APPROVED", "the change is already closed");

  const selfApproved = change.proposedBy === input.approvedBy;
  if (selfApproved && !input.selfApprovalReason)
    return fail("MISSING_PROVENANCE", "a self-approval needs a reason");
  if (hooks.check) {
    const checked = await hooks.check(tx, change);
    if (!checked.ok) return checked;
  }

  const closeStale = async (
    closedReason: "item-changed-since" | "invalid-since",
    reason: string,
  ): Promise<Result<never>> => {
    tx.commitDespiteFailure();
    const closed = await tx.closeChange(input.changeId, {
      status: "stale",
      selfApproved: false,
      closedReason,
    });
    if (!closed.ok) return closed;
    log("library.change.stale", { changeId: input.changeId, changeKind: change.kind });
    return fail("NOT_APPROVED", reason);
  };

  const refs = change.edits.map((e) => ({ itemType: e.targetType, itemKey: e.targetKey }));
  const highest = await tx.highestRevisions(refs);
  if (!highest.ok) return highest;
  const latest = await tx.latestRevisions(refs);
  if (!latest.ok) return latest;
  const plan = planRevisions(change.edits, highest.value, latest.value, rules);
  if (!plan.ok) return closeStale(plan.closedReason, plan.reason);
  if (hooks.stillValid) {
    const valid = await hooks.stillValid(tx, change);
    if (!valid.ok) return valid;
    if (valid.value) return closeStale(valid.value.closedReason, valid.value.reason);
  }

  const previous = await tx.latestVersion();
  if (!previous.ok) return previous;
  const number = (previous.value?.number ?? 0) + 1;

  // BR5.11: the library as it will stand must still give snapshot content the readers can parse,
  // both today and once every scheduled revision is in force.
  const today = istDay(input.now);
  const stopped = tx.checkpoint();
  if (!stopped.ok) return stopped;
  const parses = await parsesAfter(tx, previous.value?.number ?? 0, plan.revisions, input.now);
  if (!parses.ok) return parses;
  if (!parses.value)
    return closeStale("invalid-since", "the library after this change would not parse");

  const chainHash = sha256Hex(
    `${previous.value?.chainHash ?? ""}${canonicalJson({ changeId: change.changeId, revisions: plan.revisions })}`,
  );
  const publishedAt = input.now.toISOString();
  const closed = await tx.closeChange(input.changeId, {
    status: "approved",
    approvedBy: input.approvedBy,
    approvedAt: publishedAt,
    selfApproved,
    ...(selfApproved && input.selfApprovalReason
      ? { selfApprovalReason: input.selfApprovalReason }
      : {}),
    libraryVersion: number,
  });
  if (!closed.ok) return closed;
  const version = await tx.insertVersion({
    number,
    publishedAt,
    changeId: change.changeId,
    chainHash,
  });
  if (!version.ok) return version;
  const written = await tx.insertRevisions(number, plan.revisions);
  if (!written.ok) return written;
  const published: Published = { number, label: formatLabel(number, today), publishedAt };
  if (hooks.afterApply) {
    const after = await hooks.afterApply(tx, change, published, plan.revisions);
    if (!after.ok) return after;
  }
  log("library.change.approved", {
    changeId: change.changeId,
    changeKind: change.kind,
    count: plan.revisions.length,
  });
  return ok(published);
}
