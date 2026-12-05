import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { ChangeId, StaffId } from "@/contracts/types/ids";
import type { Page } from "@/contracts/types/interfaces/units";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import {
  allow,
  isActiveAccount,
  recordWrite,
  type Actor,
  type ChangeDeps,
} from "@/units/rules-access/changes/actor";
import { checkChangeSet, type ChangeSetFailure } from "@/units/rules-access/changes/changeSet";
import { ownProvenance, proposeAndApprove } from "@/units/rules-access/changes/ownChange";
import { setCheckLive, type PromotionInput } from "./promotion";
import { syncDeclarations, type SyncReport } from "./declarationSync";
import {
  proposeImport,
  readImportFile,
  type ImportContext,
  type ImportFailure,
  type ImportPlan,
} from "@/units/rules-access/import/launchImport";
import {
  loadLaunchData,
  type LaunchLoadInput,
  type LaunchLoadReport,
} from "@/units/rules-access/import/launchLoad";
import { publishChange } from "@/units/rules-access/library/publish";
import { istDay } from "@/units/rules-access/library/time";
import { ITEM_TYPES, itemRef } from "@/units/rules-access/model/common";
import { ORDINARY_EDIT_RULES } from "@/units/rules-access/model/editValidation";
import {
  MAX_WEB_EDITS,
  RuleChange,
  canMoveCheck,
  type ChangeWarning,
  type CheckState,
  type ItemEdit,
  type StoredRevision,
} from "@/units/rules-access/model/library";
import {
  parseChangeCursor,
  parseReviewCursor,
  type ChangeRow,
} from "@/units/rules-access/store/store";

/** The rows of one list page (performance design 4). */
const PAGE_SIZE = 200;

/** What a proposal is (C13 ProposeChangeInput without the caller). */
export interface ProposalInput {
  readonly edits: readonly ItemEdit[];
  readonly why: string;
  readonly source: string;
  readonly kind?: string;
}

/** What switch now takes (BR4.5, BR4.6). */
export interface SwitchInput {
  readonly checkId: string;
  readonly state: string;
  readonly reason: string;
}

/** One change as the internal tools list it: never an edit's value (performance design 4). */
export function changeRow(row: ChangeRow): Record<string, unknown> {
  const c = row.change;
  return {
    changeId: c.changeId,
    kind: c.kind,
    status: c.status,
    why: c.why,
    source: c.source,
    proposedBy: c.proposedBy,
    proposedAt: c.proposedAt,
    selfApproved: c.selfApproved,
    ...(c.approvedBy ? { approvedBy: c.approvedBy } : {}),
    ...(c.approvedAt ? { approvedAt: c.approvedAt } : {}),
    ...(c.selfApprovalReason ? { selfApprovalReason: c.selfApprovalReason } : {}),
    ...(c.libraryVersion !== undefined ? { libraryVersion: c.libraryVersion } : {}),
    ...(c.closedReason ? { closedReason: c.closedReason } : {}),
    editCount: row.editCount,
    targets: row.targets.map((t) => ({ ...t })),
  };
}

/** One item as the overdue list shows it, with why it is listed (BR1.3, BR1.7, BR9.6). */
function overdueRow(revision: StoredRevision, day: string): Record<string, unknown> {
  return {
    itemType: revision.itemType,
    itemKey: revision.itemKey,
    revision: revision.revision,
    owner: revision.owner,
    reviewDate: revision.reviewDate,
    reason: revision.reviewDate < day ? "review-date-passed" : "owner-inactive",
  };
}

/**
 * [ChangeService] (functional-spec W2 to W5; BR2, BR3, BR4.5 to BR4.8, BR10.3): proposing,
 * approving and withdrawing change sets, switch now, the change and overdue lists, and the doors to
 * promotion and the declaration sync. Every write is preceded by its access-log entry (BR11.2), and
 * every library write goes through the one publish path under the library lock (NFR3.4).
 */
export class ChangeService {
  constructor(private readonly deps: ChangeDeps) {}

  /**
   * W2 (BR2.1 to BR2.4, BR10.3): stores a change set as `proposed`; nothing a snapshot reads changes
   * (BR2.1). Check edits are ops; every other target is domain admin. The kind is `edit` or
   * `import`: switch now, promotion and the sync make their own changes. A refusal lists up to 100
   * failing edits (BR2.3). A replace that keeps a live check live answers with a warning (BR4.8).
   *
   * Errors: ROLE_DENIED, MISSING_PROVENANCE, VALIDATION_FAILED, UNLISTED_FIELD, PROMOTION_REQUIRED.
   */
  async propose(
    actor: Actor,
    input: ProposalInput,
  ): Promise<Result<{ changeId: ChangeId; warnings?: ChangeWarning[] }> | ChangeSetFailure> {
    const kind = input.kind ?? "edit";
    if (kind !== "edit" && kind !== "import")
      return fail("VALIDATION_FAILED", "a proposal is of kind edit or import");
    const touchesChecks = input.edits.some((e) => e.targetType === "check");
    const touchesOther = input.edits.some((e) => e.targetType !== "check");
    if (touchesChecks) {
      const role = await allow(this.deps, actor, ["ops"], false);
      if (!role.ok) return role;
    }
    if (touchesOther) {
      const role = await allow(this.deps, actor, ["domain-admin"], false);
      if (!role.ok) return role;
    }
    if (input.why.trim() === "" || input.source.trim() === "")
      return fail("MISSING_PROVENANCE", "a change needs a reason and a source");
    const proposer = await isActiveAccount(this.deps, actor.staffId);
    if (!proposer.ok) return proposer;
    if (!proposer.value) return fail("MISSING_PROVENANCE", "the proposer is not active");

    const checked = await checkChangeSet(this.deps, input.edits, ORDINARY_EDIT_RULES);
    if (!checked.ok) return checked;
    const change = RuleChange.safeParse({
      changeId: newId("ChangeId"),
      kind,
      status: "proposed",
      edits: input.edits,
      why: input.why,
      source: input.source,
      proposedBy: actor.staffId,
      proposedAt: this.deps.now().toISOString(),
      selfApproved: false,
    });
    if (!change.success) return fail("MISSING_PROVENANCE", "a change needs a reason and a source");
    const logged = await recordWrite(this.deps, actor, change.data.changeId);
    if (!logged.ok) return logged;
    const saved = await this.deps.store.saveProposedChange(change.data);
    if (!saved.ok) return saved;
    log("library.change.proposed", {
      changeId: change.data.changeId,
      changeKind: change.data.kind,
      count: change.data.edits.length,
    });
    const warnings = checked.value.warnings;
    return ok({
      changeId: change.data.changeId,
      ...(warnings.length > 0 ? { warnings } : {}),
    });
  }

  /**
   * W3 (BR3.1 to BR3.6): applies a proposed change as one library version, in one transaction
   * under the library lock. Ops or domain admin with a recent second factor on the web (NFR7.5); a
   * self-approval needs a typed reason (BR3.3). An approval through the web holds at most 2,000 edits
   * (performance design 3); a larger one goes through the builder's `large-approval` command. At
   * approval the proposer must still be active (BR3.4) and every owner too (BR1.2): an owner who is
   * no longer active makes the change stale (BR3.2).
   *
   * Errors: ROLE_DENIED, STEP_UP_REQUIRED, NOT_FOUND, NOT_APPROVED, MISSING_PROVENANCE,
   * VALIDATION_FAILED, LIBRARY_BUSY, STORE_UNAVAILABLE.
   */
  async approve(
    actor: Actor,
    input: { changeId: ChangeId; selfApprovalReason?: string },
  ): Promise<Result<{ ruleLibraryVersion: string }>> {
    const allowed = await allow(this.deps, actor, ["ops", "domain-admin"], true);
    if (!allowed.ok) return allowed;
    const found = await this.deps.store.getChange(input.changeId);
    if (!found.ok) return found;
    const change = found.value;
    if (!change) return fail("NOT_FOUND", "no such change");
    if (change.status !== "proposed") return fail("NOT_APPROVED", "the change is already closed");
    if (change.kind !== "edit" && change.kind !== "import")
      return fail("NOT_APPROVED", "this change is applied by its own route");
    if (change.proposedBy === actor.staffId && !input.selfApprovalReason)
      return fail("VALIDATION_FAILED", "a self-approval needs a reason");
    if (actor.channel === "web" && change.edits.length > MAX_WEB_EDITS)
      return fail(
        "VALIDATION_FAILED",
        "more than 2,000 edits: approve it with the large-approval command",
      );
    const logged = await recordWrite(this.deps, actor, change.changeId);
    if (!logged.ok) return logged;

    const owners = new Map<string, boolean>();
    const published = await publishChange(
      this.deps.store,
      {
        changeId: input.changeId,
        approvedBy: actor.staffId,
        ...(input.selfApprovalReason ? { selfApprovalReason: input.selfApprovalReason } : {}),
        now: this.deps.now(),
      },
      ORDINARY_EDIT_RULES,
      {
        check: async (_tx, stored) => {
          const proposer = await isActiveAccount(this.deps, stored.proposedBy);
          if (!proposer.ok) return proposer;
          return proposer.value
            ? okVoid()
            : fail("MISSING_PROVENANCE", "the proposer is no longer active");
        },
        stillValid: async (_tx, stored) => {
          for (const edit of stored.edits) {
            const owner = edit.after?.owner;
            if (typeof owner !== "string") continue;
            const active = await isActiveAccount(this.deps, owner, owners);
            if (!active.ok) return active;
            if (!active.value)
              return ok({
                closedReason: "invalid-since" as const,
                reason: "an owner is no longer an active staff account",
              });
          }
          return ok(undefined);
        },
      },
    );
    if (!published.ok) return published;
    return ok({ ruleLibraryVersion: published.value.label });
  }

  /**
   * BR2.6: the proposer or an ops user withdraws a proposed change; it becomes `withdrawn` and
   * never moves again (BR2.7). Errors: ROLE_DENIED, NOT_FOUND, NOT_APPROVED.
   */
  async withdraw(actor: Actor, changeId: ChangeId): Promise<Result<void>> {
    const found = await this.deps.store.getChange(changeId);
    if (!found.ok) return found;
    if (!found.value) {
      const role = await allow(this.deps, actor, ["ops", "domain-admin"], false);
      return role.ok ? fail("NOT_FOUND", "no such change") : role;
    }
    const isProposer = found.value.proposedBy === actor.staffId;
    const role = await allow(
      this.deps,
      actor,
      isProposer ? ["ops", "domain-admin"] : ["ops"],
      false,
    );
    if (!role.ok) return role;
    if (found.value.status !== "proposed")
      return fail("NOT_APPROVED", "the change is already closed");
    const logged = await recordWrite(this.deps, actor, changeId);
    if (!logged.ok) return logged;
    const closed = await this.deps.store.withLibraryLock((tx) =>
      tx.closeChange(changeId, {
        status: "withdrawn",
        selfApproved: false,
        closedReason: "withdrawn",
      }),
    );
    if (!closed.ok) return closed;
    log("library.change.withdrawn", { changeId, changeKind: found.value.kind });
    return okVoid();
  }

  /**
   * Switch now (BR4.5, BR4.6): ops moves a check to shadow or off in one action, with a typed reason
   * of 1 to 300 characters; the change of kind `state-switch` is proposed and approved at once as a
   * self-approval (BR1.10), and its source names the actor by staff ID. Live is never reached this
   * way (BR4.1). On the web it needs a recent second factor; the builder's pause command uses the
   * command channel.
   *
   * Errors: ROLE_DENIED, STEP_UP_REQUIRED, PROMOTION_REQUIRED, VALIDATION_FAILED, NOT_FOUND,
   * NOT_APPROVED, LIBRARY_BUSY.
   */
  async switchState(
    actor: Actor,
    input: SwitchInput,
  ): Promise<Result<{ ruleLibraryVersion: string; changeId: ChangeId }>> {
    const allowed = await allow(this.deps, actor, ["ops"], true);
    if (!allowed.ok) return allowed;
    if (input.state === "live")
      return fail("PROMOTION_REQUIRED", "a check goes live only through promotion");
    if (input.state !== "shadow" && input.state !== "off")
      return fail("VALIDATION_FAILED", "state is shadow or off");
    const reason = input.reason.trim();
    if (reason.length < 1 || reason.length > 300)
      return fail("VALIDATION_FAILED", "a reason of 1 to 300 characters is needed");
    const state: CheckState = input.state;
    const changeId = newId("ChangeId");
    const logged = await recordWrite(this.deps, actor, changeId);
    if (!logged.ok) return logged;
    const now = this.deps.now();

    const published = await this.deps.store.withLibraryLock(async (tx) => {
      const ref = { itemType: "check" as const, itemKey: input.checkId };
      const latest = await tx.latestRevisions([ref]);
      if (!latest.ok) return latest;
      const previous = latest.value.get(itemRef("check", input.checkId));
      if (!previous) return fail("NOT_FOUND", "the check has no stored row: run the sync");
      const from = previous.ended ? "retired" : (previous.value.state as CheckState);
      if (from === state) return fail("VALIDATION_FAILED", `the check is already ${state}`);
      if (!canMoveCheck(from, state, "switch-now"))
        return fail("VALIDATION_FAILED", "the check is retired");
      const ownerActive = await isActiveAccount(this.deps, previous.owner);
      if (!ownerActive.ok) return ownerActive;
      const edit: ItemEdit = {
        targetType: "check",
        targetKey: input.checkId,
        operation: "replace",
        beforeRevision: previous.revision,
        after: {
          state,
          thresholds: previous.value.thresholds ?? {},
          ...ownProvenance(previous, {
            source: `state switch by ${actor.staffId}`,
            staffId: actor.staffId,
            now,
            ownerActive: ownerActive.value,
          }),
        },
      };
      return proposeAndApprove(
        tx,
        {
          changeId,
          kind: "state-switch",
          edits: [edit],
          why: reason,
          source: `state switch by ${actor.staffId}`,
          staffId: actor.staffId,
          now,
        },
        ORDINARY_EDIT_RULES,
      );
    });
    if (!published.ok) return published;
    log("library.check.switched", { changeId, changeKind: "state-switch" });
    return ok({ ruleLibraryVersion: published.value.label, changeId });
  }

  /** Promotion (BR4.7): see {@link setCheckLive}. */
  promote(actor: Actor, input: PromotionInput): Promise<Result<{ ruleLibraryVersion: string }>> {
    return setCheckLive(this.deps, actor, input);
  }

  /** The declaration sync (BR4.2, BR4.3; R-21): see {@link syncDeclarations}. */
  sync(actor: Actor): Promise<Result<SyncReport>> {
    return syncDeclarations(this.deps, actor);
  }

  /**
   * W6 for one import file (BR6.1, BR10.3; review R-01): the named account must be active and a
   * domain admin, because an import edits reference items or catalogue entries. The file is read
   * and checked, then the change's access-log entry is written, then the change is stored as a
   * proposal (BR11.1). When the entry cannot be written, nothing is stored (BR11.2). Nothing is
   * applied: approval is a separate step. Errors: ROLE_DENIED, VALIDATION_FAILED,
   * MISSING_PROVENANCE, SCHEMA_VERSION_UNKNOWN, UNLISTED_FIELD, STORE_UNAVAILABLE.
   */
  async importFile(
    actor: Actor,
    bytes: Uint8Array,
    context: ImportContext,
    proposal: { why: string; source: string },
  ): Promise<Result<{ changeId: ChangeId; plan: ImportPlan }> | ImportFailure> {
    const allowed = await allow(this.deps, actor, ["domain-admin"], false);
    if (!allowed.ok) return allowed;
    const plan = await readImportFile(this.deps.store, bytes, context);
    if (!plan.ok) return plan;
    const proposed = await proposeImport(this.deps.store, {
      plan: plan.value,
      staffId: actor.staffId,
      why: proposal.why,
      source: proposal.source,
      now: this.deps.now(),
      beforeSave: (changeId) => recordWrite(this.deps, actor, changeId),
    });
    if (!proposed.ok) return proposed;
    return ok({ changeId: proposed.value.changeId, plan: plan.value });
  }

  /**
   * The builder's launch load (BR6.6; review R-01), on the command channel only. The named account
   * must be active and hold both ops and domain admin, because the load adds reference items,
   * catalogue entries and labelling settings (domain admin) and every check's row (ops; BR10.3). Each
   * change's access-log entry is written before that change is saved; when one cannot be written the
   * load stops there and applies nothing after it (BR11.1, BR11.2). Errors: ROLE_DENIED, the import
   * errors, STORE_UNAVAILABLE.
   */
  async launchLoad(
    actor: Actor,
    input: LaunchLoadInput,
  ): Promise<Result<LaunchLoadReport> | ImportFailure> {
    if (actor.channel !== "command" || actor.staffId !== input.staffId)
      return fail(
        "ROLE_DENIED",
        "the launch load runs as the named account on the command channel",
      );
    for (const role of ["domain-admin", "ops"] as const) {
      const allowed = await allow(this.deps, actor, [role], false);
      if (!allowed.ok) return allowed;
    }
    return loadLaunchData(this.deps.store, input, (changeId) =>
      recordWrite(this.deps, actor, changeId),
    );
  }

  /**
   * The change log (BR10.3): ops and domain admin; newest proposal first, 200 a page, each with its
   * edit count and its first 100 targets, never an edit's value. Errors: ROLE_DENIED, VALIDATION_FAILED.
   */
  async listChanges(
    actor: Actor,
    input: { after?: string; limit?: number },
  ): Promise<Result<Page<Record<string, unknown>>>> {
    const allowed = await allow(this.deps, actor, ["ops", "domain-admin"], false);
    if (!allowed.ok) return allowed;
    const after = input.after === undefined ? undefined : parseChangeCursor(input.after);
    if (input.after !== undefined && !after) return fail("VALIDATION_FAILED", "after");
    const page = await this.deps.store.listChanges({
      ...(after ? { after } : {}),
      limit: input.limit ?? PAGE_SIZE,
    });
    if (!page.ok) return page;
    return ok({
      rows: page.value.rows.map(changeRow),
      ...(page.value.next ? { next: page.value.next } : {}),
    });
  }

  /**
   * The overdue list (BR1.3, BR1.7, BR7.1, BR7.2, BR9.6): ops and domain admin only; nothing else
   * changes for an overdue item, which keeps working; every item whose latest revision
   * is not ended and whose review date has passed, or whose owner is no longer an active account,
   * oldest review date first, 200 a page. Errors: ROLE_DENIED, VALIDATION_FAILED.
   */
  async listOverdue(
    actor: Actor,
    input: { after?: string; limit?: number },
    inactiveOwners: () => Promise<Result<readonly StaffId[]>>,
  ): Promise<Result<Page<Record<string, unknown>>>> {
    const allowed = await allow(this.deps, actor, ["ops", "domain-admin"], false);
    if (!allowed.ok) return allowed;
    const after =
      input.after === undefined ? undefined : parseReviewCursor(input.after, ITEM_TYPES);
    if (input.after !== undefined && !after) return fail("VALIDATION_FAILED", "after");
    const owners = await inactiveOwners();
    if (!owners.ok) return owners;
    const day = istDay(this.deps.now());
    const page = await this.deps.store.listReviewDue({
      day,
      owners: owners.value,
      ...(after ? { after } : {}),
      limit: input.limit ?? PAGE_SIZE,
    });
    if (!page.ok) return page;
    return ok({
      rows: page.value.rows.map((r) => overdueRow(r, day)),
      ...(page.value.next ? { next: page.value.next } : {}),
    });
  }
}
