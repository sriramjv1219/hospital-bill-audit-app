import "server-only";
import type { StaffId, TestBillId } from "@/contracts/types/ids";
import type { LabelDraftRecord } from "@/units/test-set-quality/model/drafts";
import { StoreRefusal, type TestSetTx } from "@/units/test-set-quality/store/store";

/*
 * The label-draft operations of the in-memory test-set store (internal-ui CN-IU3; code-generation
 * Step 10), and the labelling status of the test-bill list (CN-IU7; Step 11). They keep the PostgreSQL store's rules: one draft per bill and labeller (a second
 * create is DRAFT_STALE), an update only over the revision the page read, and a draft only of a
 * bill that exists. `deleteBill` and `deleteBillContent` of the main file remove a bill's drafts.
 */

/** The label-draft part of the in-memory state. */
export interface DraftState {
  /** By `testBillId|labeller`. */
  labelDrafts: Map<string, LabelDraftRecord>;
  bills: Map<string, unknown>;
  labels: Map<string, { readonly testBillId: string; readonly labeller: string }>;
}

/** The label-draft operations of the transaction port. */
export type DraftTx = Pick<
  TestSetTx,
  | "labelDraft"
  | "insertLabelDraft"
  | "updateLabelDraft"
  | "deleteLabelDrafts"
  | "deleteLabelDraftsSavedBefore"
  | "labelStatus"
>;

/** The map key of a draft. */
export const draftKey = (testBillId: TestBillId, labeller: StaffId) => `${testBillId}|${labeller}`;

/** Removes every draft of a bill from the state (with the bill or its content). */
export function dropDraftsOf(state: DraftState, testBillId: TestBillId): number {
  let count = 0;
  for (const [k, d] of state.labelDrafts) {
    if (d.testBillId === testBillId) {
      state.labelDrafts.delete(k);
      count += 1;
    }
  }
  return count;
}

const copy = <T>(value: T): T => structuredClone(value);

/** The label-draft operations over the in-memory state. */
export function draftOps(s: () => DraftState, op: (name: string) => Promise<void>): DraftTx {
  return {
    labelDraft: async (testBillId, labeller) => {
      await op("labelDraft");
      return copy(s().labelDrafts.get(draftKey(testBillId, labeller)));
    },
    insertLabelDraft: async (draft) => {
      await op("insertLabelDraft");
      if (!s().bills.has(draft.testBillId)) throw new StoreRefusal("NOT_FOUND", "no such bill");
      const key = draftKey(draft.testBillId, draft.labeller);
      if (s().labelDrafts.has(key)) throw new StoreRefusal("DRAFT_STALE", "a draft exists");
      s().labelDrafts.set(key, copy(draft));
    },
    updateLabelDraft: async (draft, expectedRevision) => {
      await op("updateLabelDraft");
      const key = draftKey(draft.testBillId, draft.labeller);
      const current = s().labelDrafts.get(key);
      if (!current || current.revision !== expectedRevision) return false;
      s().labelDrafts.set(key, copy(draft));
      return true;
    },
    deleteLabelDrafts: async (testBillId, labeller) => {
      await op("deleteLabelDrafts");
      if (labeller === undefined) return dropDraftsOf(s(), testBillId);
      return s().labelDrafts.delete(draftKey(testBillId, labeller)) ? 1 : 0;
    },
    deleteLabelDraftsSavedBefore: async (instant) => {
      await op("deleteLabelDraftsSavedBefore");
      const limit = Date.parse(instant);
      let count = 0;
      for (const [k, d] of s().labelDrafts) {
        if (Date.parse(d.savedAt) <= limit) {
          s().labelDrafts.delete(k);
          count += 1;
        }
      }
      return count;
    },
    labelStatus: async (testBillIds, labeller) => {
      await op("labelStatus");
      const wanted = new Set<string>(testBillIds);
      const out = new Map<string, { ownSubmitted: boolean; otherSubmitted: boolean }>();
      for (const l of s().labels.values()) {
        if (!wanted.has(l.testBillId)) continue;
        const now = out.get(l.testBillId) ?? { ownSubmitted: false, otherSubmitted: false };
        if (l.labeller === labeller) now.ownSubmitted = true;
        else now.otherSubmitted = true;
        out.set(l.testBillId, now);
      }
      return out;
    },
  };
}
