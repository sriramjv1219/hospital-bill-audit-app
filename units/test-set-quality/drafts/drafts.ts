import "@/units/test-set-quality/boundary";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { StaffId, StaffSessionId, TestBillId } from "@/contracts/types/ids";
import type { LabelDraftView } from "@/contracts/types/interfaces/units";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import {
  LABEL_DRAFT_MAX_BYTES,
  SaveLabelDraftInput,
  TestBillRefInput,
} from "@/contracts/server/schemas/operations";
import { usableBill } from "@/units/test-set-quality/labels/labels";
import type { TestBillRecord } from "@/units/test-set-quality/model/entities";
import {
  authorize,
  instantOf,
  LABELLERS,
  parse,
  runOperation,
  type OperationDeps,
} from "@/units/test-set-quality/run";
import type { TestSetStore, TestSetTx } from "@/units/test-set-quality/store/store";

/*
 * Server-side label drafts (internal-ui change note CN-IU3; functional-spec W9 and section 9;
 * security-design section 9; NFR8.3; BR4.2, BR4.3; code-generation Step 10). A draft is one
 * labeller's work in progress on one in-set real bill. Only its author reads it (FR16.7). It is
 * checked against the loose draft shape and refused over 2 MiB (DRAFT_TOO_LARGE); the strict label
 * envelope applies only at `submitLabels`. Each save names the revision it last read: `0` creates
 * only, `n` replaces revision `n` only, and anything else is DRAFT_STALE, so one tab never
 * overwrites another unseen. Once both labels are in every draft call answers LABELS_COMPLETE, and a
 * bill not in the set answers NOT_FOUND, so a tab left open can never re-create a draft.
 *
 * Logging: a read and a discard write one access-log entry each through `authorize`. Saves come
 * once a minute, so the first save of each staff session writes one entry for the bill and later
 * saves of that session write none: the role is checked with `checkAccess` (no entry) and the
 * draft keeps `loggedForSession`, the staff session whose save last wrote the entry.
 */

/** What the draft operations need. */
export interface DraftDeps extends OperationDeps {
  readonly store: TestSetStore;
}

/** The UTF-8 byte length of the draft's JSON, as the 2 MiB limit counts it. */
export function draftBytes(draft: unknown): number {
  return new TextEncoder().encode(JSON.stringify(draft)).length;
}

/** The bill a draft may be kept for: real, in the set, and not yet with both labels (NFR8.3). */
async function draftableBill(
  tx: TestSetTx,
  testBillId: TestBillId,
  forUpdate = false,
): Promise<Result<TestBillRecord>> {
  const bill = usableBill(await tx.bill(testBillId, { forUpdate }));
  if (!bill.ok) return bill;
  const labels = await tx.labels(testBillId);
  if (labels.length >= 2 || labels.some((l) => l.frozen) || (await tx.reconciliation(testBillId))) {
    return fail("LABELS_COMPLETE", "both labels are in");
  }
  return bill;
}

/**
 * The role check of a save, with no entry (CN-TQ5's `checkAccess`). A role refusal goes through
 * `authorize`, so it is logged as role-denied like every other (BR11.2).
 */
async function checkSaveRole(
  deps: DraftDeps,
  staffId: StaffId,
  staffSessionId: StaffSessionId,
  testBillId: TestBillId,
): Promise<Result<void>> {
  const answer = await deps.access.checkAccess({
    staffId,
    staffSessionId,
    roles: [...LABELLERS],
    action: "write",
    targetType: "label",
    targetId: testBillId,
  });
  if (answer.ok) return answer;
  if (answer.error.code === "ROLE_DENIED") {
    const denied = await authorize(deps, {
      staffId,
      roles: LABELLERS,
      action: "write",
      targetType: "label",
      targetId: testBillId,
    });
    return denied.ok ? fail("ROLE_DENIED", "role missing") : denied;
  }
  const passed: readonly ErrorCode[] = ["STORE_UNAVAILABLE", "NOT_SIGNED_IN"];
  return passed.includes(answer.error.code)
    ? answer
    : fail("STORE_UNAVAILABLE", "the access check could not be made");
}

/** The caller's own draft, or revision 0 when there is none (W9 step 3). */
export function readLabelDraft(deps: DraftDeps, raw: unknown): Promise<Result<LabelDraftView>> {
  return runOperation(deps, "readLabelDraft", async () => {
    const input = parse(TestBillRefInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: LABELLERS,
      action: "read",
      targetType: "label",
      targetId: i.testBillId,
    });
    if (!allowed.ok) return allowed;
    return deps.store.transaction("app", async (tx): Promise<Result<LabelDraftView>> => {
      const bill = await draftableBill(tx, i.testBillId);
      if (!bill.ok) return bill;
      const draft = await tx.labelDraft(i.testBillId, i.staffId);
      if (!draft) return ok({ revision: 0 });
      return ok({ revision: draft.revision, savedAt: draft.savedAt, draft: draft.draft });
    });
  });
}

/** Saves the caller's draft over the revision last read (W9 step 5; BR4.2; NFR8.3). */
export function saveLabelDraft(
  deps: DraftDeps,
  raw: unknown,
): Promise<Result<{ revision: number; savedAt: string }>> {
  return runOperation(deps, "saveLabelDraft", async () => {
    const input = parse(SaveLabelDraftInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const role = await checkSaveRole(deps, i.staffId, i.staffSessionId, i.testBillId);
    if (!role.ok) return role;
    if (draftBytes(i.draft) > LABEL_DRAFT_MAX_BYTES) {
      return fail("DRAFT_TOO_LARGE", "the draft is over 2 MiB");
    }
    // The once-per-session entry: written unless this session's save already wrote it.
    const marker = await deps.store.transaction("app", async (tx) => {
      const bill = await draftableBill(tx, i.testBillId);
      if (!bill.ok) return bill;
      const draft = await tx.labelDraft(i.testBillId, i.staffId);
      return ok(draft?.loggedForSession);
    });
    if (!marker.ok) return marker;
    if (marker.value !== i.staffSessionId) {
      const logged = await authorize(deps, {
        staffId: i.staffId,
        roles: LABELLERS,
        action: "write",
        targetType: "label",
        targetId: i.testBillId,
      });
      if (!logged.ok) return logged;
    }
    const savedAt = instantOf(deps.clock);
    return deps.store.transaction("app", async (tx) => {
      const bill = await draftableBill(tx, i.testBillId, true);
      if (!bill.ok) return bill;
      const record = {
        testBillId: i.testBillId,
        labeller: i.staffId,
        revision: i.revision + 1,
        draft: i.draft,
        loggedForSession: i.staffSessionId,
        savedAt,
      };
      if (i.revision === 0) {
        // Create only: an existing draft is DRAFT_STALE (the store's unique key).
        await tx.insertLabelDraft(record);
      } else if (!(await tx.updateLabelDraft(record, i.revision))) {
        return fail("DRAFT_STALE", "the draft was changed since it was read");
      }
      return ok({ revision: record.revision, savedAt });
    });
  });
}

/** Deletes the caller's draft ("Discard draft"); having none is not an error (W9 step 8). */
export function discardLabelDraft(deps: DraftDeps, raw: unknown): Promise<Result<void>> {
  return runOperation(deps, "discardLabelDraft", async () => {
    const input = parse(TestBillRefInput, raw);
    if (!input.ok) return input;
    const i = input.value;
    const allowed = await authorize(deps, {
      staffId: i.staffId,
      roles: LABELLERS,
      action: "write",
      targetType: "label",
      targetId: i.testBillId,
    });
    if (!allowed.ok) return allowed;
    return deps.store.transaction("app", async (tx): Promise<Result<void>> => {
      const bill = await draftableBill(tx, i.testBillId, true);
      if (!bill.ok) return bill;
      await tx.deleteLabelDrafts(i.testBillId, i.staffId);
      return okVoid();
    });
  });
}
