import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { ChangeId, StaffId } from "@/contracts/types/ids";
import { fail } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { addDays, istDay } from "@/units/rules-access/library/time";
import {
  publishInTx,
  type PublishHooks,
  type Published,
} from "@/units/rules-access/library/publish";
import type { EditRules } from "@/units/rules-access/model/editValidation";
import {
  RuleChange,
  type ChangeKind,
  type ItemEdit,
  type StoredRevision,
} from "@/units/rules-access/model/library";
import type { LibraryTx } from "@/units/rules-access/store/store";

/** What one change proposed and approved by its own actor in one transaction is made of. */
export interface OwnChange {
  readonly changeId?: ChangeId;
  readonly kind: Extract<ChangeKind, "state-switch" | "promotion" | "declaration-sync">;
  readonly edits: readonly ItemEdit[];
  /** The change's why, which is also the self-approval reason (BR1.10, BR3.3): 1 to 300 characters. */
  readonly why: string;
  readonly source: string;
  readonly staffId: StaffId;
  readonly now: Date;
}

/**
 * Proposes and approves a change in one transaction, as a self-approval whose reason is its why
 * (BR4.6, BR4.7, BR4.2 (c); BR1.10, BR3.3). Used by switch now, promotion and the declaration sync.
 * The proposal is written in the same transaction as the approval: if the approval is refused, the
 * proposal is rolled back with it, unless the approval closed the change as stale, which is kept
 * (BR3.2).
 */
export async function proposeAndApprove(
  tx: LibraryTx,
  change: OwnChange,
  rules: EditRules,
  hooks: PublishHooks = {},
): Promise<Result<Published & { changeId: ChangeId }>> {
  const parsed = RuleChange.safeParse({
    changeId: change.changeId ?? newId("ChangeId"),
    kind: change.kind,
    status: "proposed",
    edits: change.edits,
    why: change.why,
    source: change.source,
    proposedBy: change.staffId,
    proposedAt: change.now.toISOString(),
    selfApproved: false,
  });
  if (!parsed.success) return fail("VALIDATION_FAILED", "the change did not match its shape");
  if (change.why.length > 300)
    return fail("VALIDATION_FAILED", "the reason is 1 to 300 characters");
  const inserted = await tx.insertChange(parsed.data);
  if (!inserted.ok) return inserted;
  const published = await publishInTx(
    tx,
    {
      changeId: parsed.data.changeId,
      approvedBy: change.staffId,
      selfApprovalReason: change.why,
      now: change.now,
    },
    rules,
    hooks,
  );
  return published.ok
    ? { ok: true, value: { ...published.value, changeId: parsed.data.changeId } }
    : published;
}

/**
 * The provenance of a revision written by switch now, promotion or the sync (BR1.10): the given
 * source, starting today (IST), the item's owner when that account is still active or else the
 * actor, and the inherited review date unless it has passed, when it becomes a year from today.
 */
export function ownProvenance(
  previous: Pick<StoredRevision, "owner" | "reviewDate"> | undefined,
  input: { source: string; staffId: StaffId; now: Date; ownerActive: boolean },
): { source: string; effectiveFrom: string; owner: StaffId; reviewDate: string } {
  const today = istDay(input.now);
  const inherited = previous?.reviewDate;
  return {
    source: input.source,
    effectiveFrom: today,
    owner: previous && input.ownerActive ? previous.owner : input.staffId,
    reviewDate: inherited !== undefined && inherited >= today ? inherited : addDays(today, 365),
  };
}
