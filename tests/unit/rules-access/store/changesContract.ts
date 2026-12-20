// The Bolt 13 part of the store contract (plan Step 22): the change list, the overdue list, the
// promotion record and the publish hooks, run against the in-memory store here and against real
// PostgreSQL in tests/db. Synthetic data only.
import type { ChangeId, PromotionId, StaffId, StaffSessionId } from "@/contracts/types/ids";
import { fail, okVoid, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { publishChange } from "@/units/rules-access/library/publish";
import { ORDINARY_EDIT_RULES } from "@/units/rules-access/model/editValidation";
import { RuleChange, type ItemEdit } from "@/units/rules-access/model/library";
import {
  LISTED_TARGETS,
  parseChangeCursor,
  parseReviewCursor,
  type LockLimits,
  type RulesAccessStore,
} from "@/units/rules-access/store/store";
import { ITEM_TYPES } from "@/units/rules-access/model/common";
import { BUILDER, FOUNDER, NOW, applyEdits, provenance, refAdd, refReplace } from "../helpers";
import type { StoreFactory, StoreHarness } from "./storeContract";

const FAST: LockLimits = { lockWaitMs: 1_000, transactionMs: 90_000 };
const CHECK = "chk_dup-01";

/** A proposed change saved to the store, proposed at `at`. */
async function save(
  store: RulesAccessStore,
  edits: ItemEdit[],
  at: Date,
  by: StaffId = BUILDER,
): Promise<RuleChange> {
  const change = RuleChange.parse({
    changeId: newId("ChangeId"),
    kind: "edit",
    status: "proposed",
    edits,
    why: "synthetic",
    source: "SYNTHETIC - NOT REAL DATA",
    proposedBy: by,
    proposedAt: at.toISOString(),
    selfApproved: false,
  });
  const saved = await store.saveProposedChange(change);
  if (!saved.ok) throw new Error(saved.error.code);
  return change;
}

const checkAdd = (state: "shadow" | "live", promotion?: string): ItemEdit => ({
  targetType: "check",
  targetKey: CHECK,
  operation: "add",
  after: {
    state,
    thresholds: {},
    ...(promotion ? { promotionRecordId: promotion } : {}),
    ...provenance(),
  },
});

export function describeChangesContract(name: string, factory: StoreFactory): void {
  describe(`changes and promotions store contract: ${name}`, () => {
    let harness: StoreHarness;
    let store: RulesAccessStore;
    const open = async (limits: LockLimits = FAST) => {
      harness = await factory(limits);
      store = harness.store;
    };
    afterEach(async () => {
      await harness?.cleanup();
    });

    it("lists changes newest first in keyset pages, by status, with the edit count and first targets", async () => {
      await open();
      const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
      const a = await save(store, [refAdd("gst-rate", "a", { rate: 0.1 })], at(1));
      const b = await save(store, [refAdd("gst-rate", "b", { rate: 0.1 })], at(2));
      const many = Array.from({ length: LISTED_TARGETS + 5 }, (_, i) =>
        refAdd("gst-rate", `m${String(i).padStart(3, "0")}`, { rate: 0.1 }),
      );
      const c = await save(store, many, at(3));
      await applyEdits(store, [refAdd("gst-rate", "z", { rate: 0.1 })], { now: at(0) });

      const first = await store.listChanges({ limit: 2 });
      if (!first.ok) throw new Error(first.error.code);
      expect(first.value.rows.map((r) => r.change.changeId)).toEqual([c.changeId, b.changeId]);
      expect(first.value.rows[0].editCount).toBe(LISTED_TARGETS + 5);
      expect(first.value.rows[0].targets).toHaveLength(LISTED_TARGETS);
      expect(first.value.rows[0].targets[0]).toEqual({
        targetType: "reference-item",
        targetKey: "gst-rate/m000",
        operation: "add",
      });
      expect(first.value.rows[0].change).not.toHaveProperty("edits");
      const cursor = parseChangeCursor(first.value.next ?? "");
      expect(cursor).toBeDefined();
      const second = await store.listChanges({ limit: 2, after: cursor });
      if (!second.ok) throw new Error(second.error.code);
      expect(second.value.rows.map((r) => r.change.changeId)).toEqual([
        a.changeId,
        expect.any(String),
      ]);
      expect(second.value.next).toBeUndefined();

      const approved = await store.listChanges({ status: "approved", limit: 10 });
      expect(approved.ok && approved.value.rows.map((r) => r.change.status)).toEqual(["approved"]);
      const proposed = await store.listChanges({ status: "proposed", limit: 10 });
      expect(proposed.ok && proposed.value.rows).toHaveLength(3);
    });

    it("lists items past their review date or owned by a given account, oldest first, never an ended one", async () => {
      await open();
      await applyEdits(store, [
        refAdd("gst-rate", "old", { rate: 0.1 }, {}, { reviewDate: "2026-06-01" }),
        refAdd("gst-rate", "older", { rate: 0.1 }, {}, { reviewDate: "2026-03-01" }),
        refAdd("gst-rate", "fresh", { rate: 0.1 }, {}, { reviewDate: "2027-06-01" }),
        refAdd(
          "gst-rate",
          "orphan",
          { rate: 0.1 },
          {},
          { owner: FOUNDER, reviewDate: "2027-06-01" },
        ),
        refAdd("gst-rate", "gone", { rate: 0.1 }, {}, { reviewDate: "2026-01-01" }),
      ]);
      await applyEdits(store, [
        {
          targetType: "reference-item",
          targetKey: "gst-rate/gone",
          operation: "end",
          beforeRevision: 1,
          endOn: "2026-02-01",
        },
        refReplace("gst-rate", "old", 1, { rate: 0.2 }, {}, { reviewDate: "2026-07-01" }),
      ]);
      const due = await store.listReviewDue({ day: "2026-12-02", owners: [FOUNDER], limit: 2 });
      if (!due.ok) throw new Error(due.error.code);
      expect(due.value.rows.map((r) => [r.itemKey, r.reviewDate])).toEqual([
        ["gst-rate/older", "2026-03-01"],
        ["gst-rate/old", "2026-07-01"],
      ]);
      const after = parseReviewCursor(due.value.next ?? "", ITEM_TYPES);
      expect(after).toBeDefined();
      const rest = await store.listReviewDue({
        day: "2026-12-02",
        owners: [FOUNDER],
        limit: 2,
        after,
      });
      expect(rest.ok && rest.value.rows.map((r) => r.itemKey)).toEqual(["gst-rate/orphan"]);
      const noOwners = await store.listReviewDue({ day: "2026-12-02", owners: [], limit: 10 });
      expect(noOwners.ok && noOwners.value.rows.map((r) => r.itemKey)).toEqual([
        "gst-rate/older",
        "gst-rate/old",
      ]);
    });

    it("records a promotion with its version in one transaction, once per promotion record (BR4.7; NFR4.1)", async () => {
      await open();
      await applyEdits(store, [checkAdd("shadow")], {
        kind: "declaration-sync",
        rules: { allowLive: false, declarationSync: true },
      });
      const promotionId = newId("PromotionId") as PromotionId;
      const session = newId("StaffSessionId") as StaffSessionId;
      const promote = async (id: PromotionId) => {
        const change = await save(
          store,
          [
            {
              targetType: "check",
              targetKey: CHECK,
              operation: "replace",
              beforeRevision: 1,
              after: { state: "live", thresholds: {}, promotionRecordId: id, ...provenance() },
            },
          ],
          NOW,
        );
        return publishChange(
          store,
          {
            changeId: change.changeId,
            approvedBy: BUILDER,
            selfApprovalReason: "promoted",
            now: NOW,
          },
          { allowLive: true, declarationSync: false },
          {
            check: async (tx) => {
              const used = await tx.findPromotion(id);
              if (!used.ok) return used;
              return used.value ? fail("PROMOTION_REQUIRED", "record already used") : okVoid();
            },
            afterApply: (tx, c, published) =>
              tx.insertPromotion({
                promotionId: id,
                checkId: CHECK as never,
                changeId: c.changeId,
                libraryVersion: published.number,
                staffId: BUILDER,
                staffSessionId: session,
                steppedUpAt: NOW.toISOString(),
                promotedAt: published.publishedAt,
              }),
          },
        );
      };
      const first = await promote(promotionId);
      expect(first).toMatchObject({ ok: true, value: { number: 2 } });
      const promotions = await store.promotionsOf(CHECK);
      expect(promotions.ok && promotions.value).toEqual([
        expect.objectContaining({ promotionId, libraryVersion: 2, staffSessionId: session }),
      ]);
      const again = await promote(promotionId);
      expect(again).toMatchObject({ ok: false, error: { code: "PROMOTION_REQUIRED" } });
      expect((await store.latestVersion()).ok && (await store.latestVersion())).toMatchObject({
        value: { number: 2 },
      });
    });

    it("reads the last non-promotion version and a check's standing for promotionBasis (CN-44)", async () => {
      await open();
      expect(await store.latestNonPromotionVersion()).toEqual({ ok: true, value: undefined });
      expect(await store.checkState(CHECK)).toEqual({ ok: true, value: undefined });
      await applyEdits(store, [checkAdd("shadow")], {
        kind: "declaration-sync",
        rules: { allowLive: false, declarationSync: true },
      });
      expect(await store.checkState(CHECK)).toEqual({ ok: true, value: { state: "shadow" } });
      const record = newId("PromotionId") as PromotionId;
      await applyEdits(
        store,
        [
          {
            targetType: "check",
            targetKey: CHECK,
            operation: "replace",
            beforeRevision: 1,
            after: { state: "live", thresholds: {}, promotionRecordId: record, ...provenance() },
          },
        ],
        { kind: "promotion", rules: { allowLive: true, declarationSync: false } },
      );
      const lastEdit = await store.latestNonPromotionVersion();
      expect(lastEdit).toMatchObject({ ok: true, value: { number: 1 } });
      expect(await store.latestVersion()).toMatchObject({ ok: true, value: { number: 2 } });
      expect(await store.checkState(CHECK)).toEqual({
        ok: true,
        value: { state: "live", promotionRecordId: record },
      });
      await applyEdits(
        store,
        [
          {
            targetType: "check",
            targetKey: CHECK,
            operation: "end",
            beforeRevision: 2,
            endOn: "2026-12-02",
          },
        ],
        { kind: "declaration-sync", rules: { allowLive: true, declarationSync: true } },
      );
      expect(await store.latestNonPromotionVersion()).toMatchObject({
        ok: true,
        value: { number: 3 },
      });
      expect(await store.checkState(CHECK)).toEqual({ ok: true, value: { state: "retired" } });
      expect(await store.checkState("chk_not-stored")).toEqual({ ok: true, value: undefined });
    });

    it("rolls back the version when the after-apply write fails: all or nothing", async () => {
      await open();
      const change = await save(store, [refAdd("gst-rate", "a", { rate: 0.1 })], NOW);
      const result = await publishChange(
        store,
        { changeId: change.changeId, approvedBy: FOUNDER, now: NOW },
        ORDINARY_EDIT_RULES,
        { afterApply: async () => fail("STORE_UNAVAILABLE", "synthetic failure") },
      );
      expect(result).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
      expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
      const kept = await store.getChange(change.changeId);
      expect(kept.ok && kept.value?.status).toBe("proposed");
    });

    it("closes a change as stale when a hook says it is no longer valid, and keeps that record", async () => {
      await open();
      const change = await save(store, [refAdd("gst-rate", "a", { rate: 0.1 })], NOW);
      const result = await publishChange(
        store,
        { changeId: change.changeId, approvedBy: FOUNDER, now: NOW },
        ORDINARY_EDIT_RULES,
        {
          stillValid: async () =>
            ok({ closedReason: "invalid-since" as const, reason: "an owner is no longer active" }),
        },
      );
      expect(result).toMatchObject({ ok: false, error: { code: "NOT_APPROVED" } });
      const closed = await store.getChange(change.changeId as ChangeId);
      expect(closed.ok && closed.value).toMatchObject({
        status: "stale",
        closedReason: "invalid-since",
      });
      expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
    });

    it("leaves the change proposed when a check hook refuses", async () => {
      await open();
      const change = await save(store, [refAdd("gst-rate", "a", { rate: 0.1 })], NOW);
      const result = await publishChange(
        store,
        { changeId: change.changeId, approvedBy: FOUNDER, now: NOW },
        ORDINARY_EDIT_RULES,
        { check: async () => fail("MISSING_PROVENANCE", "proposer inactive") },
      );
      expect(result).toMatchObject({ ok: false, error: { code: "MISSING_PROVENANCE" } });
      const kept = await store.getChange(change.changeId);
      expect(kept.ok && kept.value?.status).toBe("proposed");
    });

    it("never alters a closed change: a second approval and a withdrawal are refused", async () => {
      await open();
      const { changeId } = await applyEdits(store, [refAdd("gst-rate", "a", { rate: 0.1 })]);
      const again = await publishChange(
        store,
        { changeId, approvedBy: FOUNDER, now: NOW },
        ORDINARY_EDIT_RULES,
      );
      expect(again).toMatchObject({ ok: false, error: { code: "NOT_APPROVED" } });
      const withdrawn = await store.withLibraryLock((tx) =>
        tx.closeChange(changeId, {
          status: "withdrawn",
          selfApproved: false,
          closedReason: "withdrawn",
        }),
      );
      expect(withdrawn).toMatchObject({ ok: false, error: { code: "NOT_APPROVED" } });
      const kept = await store.getChange(changeId);
      expect(kept.ok && kept.value?.status).toBe("approved");
    });

    it("closes a change as stale when its item changed since it was proposed (BR3.2)", async () => {
      await open();
      await applyEdits(store, [refAdd("gst-rate", "a", { rate: 0.1 })]);
      const late = await save(store, [refReplace("gst-rate", "a", 1, { rate: 0.3 })], NOW);
      await applyEdits(store, [refReplace("gst-rate", "a", 1, { rate: 0.2 })]);
      const result = await publishChange(
        store,
        { changeId: late.changeId, approvedBy: FOUNDER, now: NOW },
        ORDINARY_EDIT_RULES,
      );
      expect(result).toMatchObject({ ok: false, error: { code: "NOT_APPROVED" } });
      const closed = await store.getChange(late.changeId);
      expect(closed.ok && closed.value).toMatchObject({
        status: "stale",
        closedReason: "item-changed-since",
      });
    });

    it("refuses an edit to a retired check outside the sync, and keeps a live check live only under its record (R-15)", async () => {
      await open();
      const sync = { allowLive: true, declarationSync: true };
      const record = newId("PromotionId");
      await applyEdits(store, [checkAdd("live", record)], {
        kind: "declaration-sync",
        rules: sync,
      });
      const keep = await applyEdits(store, [
        {
          targetType: "check",
          targetKey: CHECK,
          operation: "replace",
          beforeRevision: 1,
          after: { state: "live", thresholds: {}, promotionRecordId: record, ...provenance() },
        },
      ]);
      expect(keep.published.ok).toBe(true);
      const other = await applyEdits(store, [
        {
          targetType: "check",
          targetKey: CHECK,
          operation: "replace",
          beforeRevision: 2,
          after: {
            state: "live",
            thresholds: {},
            promotionRecordId: newId("PromotionId"),
            ...provenance(),
          },
        },
      ]);
      expect(other.published).toMatchObject({ ok: false, error: { code: "NOT_APPROVED" } });
      await applyEdits(
        store,
        [
          {
            targetType: "check",
            targetKey: CHECK,
            operation: "end",
            beforeRevision: 2,
            endOn: "2026-12-02",
          },
        ],
        { kind: "declaration-sync", rules: sync },
      );
      const touch = await applyEdits(store, [
        {
          targetType: "check",
          targetKey: CHECK,
          operation: "replace",
          beforeRevision: 3,
          after: { state: "off", thresholds: {}, ...provenance() },
        },
      ]);
      expect(touch.published).toMatchObject({ ok: false, error: { code: "NOT_APPROVED" } });
    });
  });
}
