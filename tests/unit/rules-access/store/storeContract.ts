// The contract every RulesAccessStore must meet (plan Steps 5 and 6): run against the in-memory store
// here and against real PostgreSQL in tests/db. Synthetic data only.
import type { ChangeId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import { publishChange } from "@/units/rules-access/library/publish";
import { ORDINARY_EDIT_RULES } from "@/units/rules-access/model/editValidation";
import { RuleChange } from "@/units/rules-access/model/library";
import type { LockLimits, RulesAccessStore } from "@/units/rules-access/store/store";
import { BUILDER, NOW, applyEdits, labellingAdd, refAdd, refReplace } from "../helpers";

/** What a contract run needs from its host: a fresh store with these lock limits, and its clean-up. */
export interface StoreHarness {
  readonly store: RulesAccessStore;
  cleanup(): Promise<void>;
}
export type StoreFactory = (limits: LockLimits) => Promise<StoreHarness>;

const FAST: LockLimits = { lockWaitMs: 1_000, transactionMs: 90_000 };

function proposed(edits = [refAdd("gst-rate", "k1", { rate: 0.1 })]) {
  return RuleChange.parse({
    changeId: newId("ChangeId"),
    kind: "edit",
    status: "proposed",
    edits,
    why: "synthetic",
    source: "SYNTHETIC - NOT REAL DATA",
    proposedBy: BUILDER,
    proposedAt: NOW.toISOString(),
    selfApproved: false,
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function describeStoreContract(name: string, factory: StoreFactory): void {
  describe(`store contract: ${name}`, () => {
    let harness: StoreHarness;
    let store: RulesAccessStore;
    const open = async (limits: LockLimits = FAST) => {
      harness = await factory(limits);
      store = harness.store;
    };
    afterEach(async () => {
      await harness?.cleanup();
    });

    it("starts empty: no version, no rows, and answers a ping", async () => {
      await open();
      expect(await store.ping()).toEqual({ ok: true, value: undefined });
      expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
      const rows = await store.snapshotRows(1, "2026-12-02");
      expect(rows).toEqual({ ok: true, value: { rows: [], listVersions: {} } });
      expect(await store.versions([1, 2])).toEqual({ ok: true, value: [] });
    });

    it("publishes versions 1, 2, 3 in order, each with its own chain hash", async () => {
      await open();
      const a = await applyEdits(store, [refAdd("gst-rate", "a", { rate: 0.1 })]);
      const b = await applyEdits(store, [refAdd("gst-rate", "b", { rate: 0.2 })]);
      const c = await applyEdits(store, [refAdd("gst-rate", "c", { rate: 0.3 })]);
      expect([a, b, c].map((r) => (r.published.ok ? r.published.value.number : 0))).toEqual([
        1, 2, 3,
      ]);
      const versions = await store.versions([1, 2, 3]);
      if (!versions.ok) throw new Error("versions");
      expect(versions.value.map((v) => v.number)).toEqual([1, 2, 3]);
      expect(new Set(versions.value.map((v) => v.chainHash)).size).toBe(3);
      expect(versions.value[0].changeId).toBe(a.changeId);
      const latest = await store.latestVersion();
      expect(latest.ok && latest.value?.number).toBe(3);
      const change = await store.getChange(b.changeId);
      expect(change.ok && change.value).toMatchObject({
        status: "approved",
        libraryVersion: 2,
        selfApproved: true,
        approvedBy: BUILDER,
      });
    });

    it("keeps every revision of an item and reads the highest (BR1.4)", async () => {
      await open();
      await applyEdits(store, [refAdd("gst-rate", "k", { rate: 0.1 })]);
      await applyEdits(store, [
        {
          targetType: "reference-item",
          targetKey: "gst-rate/k",
          operation: "replace",
          beforeRevision: 1,
          after: {
            value: { rate: 0.2 },
            source: "s",
            effectiveFrom: "2026-02-01",
            owner: BUILDER,
            reviewDate: "2027-01-01",
          },
        },
      ]);
      const highest = await store.highestRevisions([
        { itemType: "reference-item", itemKey: "gst-rate/k" },
        { itemType: "reference-item", itemKey: "gst-rate/none" },
      ]);
      expect(highest.ok && [...highest.value.entries()]).toEqual([
        ["reference-item|gst-rate/k", 2],
      ]);
      const rows = await store.snapshotRows(2, "2026-12-02");
      expect(rows.ok && rows.value.rows.map((r) => [r.revision, r.libraryVersion])).toEqual(
        expect.arrayContaining([
          [1, 1],
          [2, 2],
        ]),
      );
    });

    it("filters rows by version and by the day they take effect, and says which version changed each list", async () => {
      await open();
      await applyEdits(store, [
        refAdd("gst-rate", "a", { rate: 0.1 }, {}, { effectiveFrom: "2026-03-01" }),
      ]);
      await applyEdits(store, [refAdd("nppa-device-cap", "d", { capPaise: 5 })]);
      const early = await store.snapshotRows(2, "2026-02-28");
      expect(early.ok && early.value.rows.map((r) => r.itemKey)).toEqual(["nppa-device-cap/d"]);
      const upToOne = await store.snapshotRows(1, "2026-12-31");
      expect(upToOne.ok && upToOne.value.rows.map((r) => r.itemKey)).toEqual(["gst-rate/a"]);
      const both = await store.snapshotRows(2, "2026-12-31");
      expect(both.ok && both.value.listVersions).toEqual({ "gst-rate": 1, "nppa-device-cap": 2 });
    });

    it("refuses version numbers and revision numbers out of order, and leaves nothing behind", async () => {
      await open();
      const change = proposed();
      expect((await store.saveProposedChange(change)).ok).toBe(true);
      const skipped = await store.withLibraryLock((tx) =>
        tx.insertVersion({
          number: 5,
          publishedAt: NOW.toISOString(),
          changeId: change.changeId,
          chainHash: "a".repeat(64),
        }),
      );
      expect(skipped.ok).toBe(false);
      const wrongRevision = await store.withLibraryLock(async (tx) => {
        const v = await tx.insertVersion({
          number: 1,
          publishedAt: NOW.toISOString(),
          changeId: change.changeId,
          chainHash: "a".repeat(64),
        });
        if (!v.ok) return v;
        return tx.insertRevisions(1, [
          {
            itemType: "reference-item",
            itemKey: "gst-rate/z",
            revision: 2,
            value: { value: { rate: 0.1 } },
            ended: false,
            source: "s",
            effectiveFrom: "2026-01-01",
            owner: BUILDER,
            reviewDate: "2027-01-01",
          },
        ]);
      });
      expect(wrongRevision.ok).toBe(false);
      expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
    });

    it("refuses a change ID used twice", async () => {
      await open();
      const change = proposed();
      expect((await store.saveProposedChange(change)).ok).toBe(true);
      expect((await store.saveProposedChange(change)).ok).toBe(false);
    });

    it("never alters a closed change (BR2.7)", async () => {
      await open();
      const { changeId } = await applyEdits(store, [refAdd("gst-rate", "k", { rate: 0.1 })]);
      const again = await publishChange(
        store,
        { changeId, approvedBy: BUILDER, selfApprovalReason: "again", now: NOW },
        ORDINARY_EDIT_RULES,
      );
      expect(again).toMatchObject({ ok: false, error: { code: "NOT_APPROVED" } });
      const direct = await store.withLibraryLock((tx) =>
        tx.closeChange(changeId, {
          status: "withdrawn",
          selfApproved: false,
          closedReason: "withdrawn",
        }),
      );
      expect(direct).toMatchObject({ ok: false, error: { code: "NOT_APPROVED" } });
      const change = await store.getChange(changeId);
      expect(change.ok && change.value?.status).toBe("approved");
    });

    it("rolls everything back when the body fails, unless it asks to keep its writes", async () => {
      await open();
      const change = proposed();
      await store.saveProposedChange(change);
      const failed = await store.withLibraryLock(async (tx) => {
        const v = await tx.insertVersion({
          number: 1,
          publishedAt: NOW.toISOString(),
          changeId: change.changeId,
          chainHash: "b".repeat(64),
        });
        if (!v.ok) return v;
        return {
          ok: false as const,
          error: { code: "VALIDATION_FAILED" as const, reason: "test" },
        };
      });
      expect(failed.ok).toBe(false);
      expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });

      const kept = await store.withLibraryLock(async (tx) => {
        tx.commitDespiteFailure();
        await tx.closeChange(change.changeId, {
          status: "stale",
          selfApproved: false,
          closedReason: "item-changed-since",
        });
        return { ok: false as const, error: { code: "NOT_APPROVED" as const, reason: "stale" } };
      });
      expect(kept.ok).toBe(false);
      const after = await store.getChange(change.changeId);
      expect(after.ok && after.value).toMatchObject({
        status: "stale",
        closedReason: "item-changed-since",
      });
    });

    it("applies a change all or nothing: a stale second edit leaves no revision of the first (BR2.5)", async () => {
      await open();
      await applyEdits(store, [refAdd("gst-rate", "k", { rate: 0.1 })]);
      const { published } = await applyEdits(store, [
        refAdd("gst-rate", "fresh", { rate: 0.3 }),
        // Written against revision 5, which does not exist: the whole change is stale.
        {
          targetType: "reference-item",
          targetKey: "gst-rate/k",
          operation: "replace",
          beforeRevision: 5,
          after: {
            value: { rate: 0.2 },
            source: "s",
            effectiveFrom: "2026-02-01",
            owner: BUILDER,
            reviewDate: "2027-01-01",
          },
        },
      ]);
      expect(published).toMatchObject({ ok: false, error: { code: "NOT_APPROVED" } });
      const top = await store.latestVersion();
      expect(top.ok && top.value?.number).toBe(1);
      const rows = await store.snapshotRows(9, "2026-12-31");
      expect(rows.ok && rows.value.rows.map((r) => r.itemKey)).toEqual(["gst-rate/k"]);
    });

    it("pages the latest revision of each item in key order, 200 at most", async () => {
      await open();
      await applyEdits(
        store,
        ["c", "a", "b", "d"].map((k) => refAdd("gst-rate", k, { rate: 0.1 })),
      );
      const first = await store.listLatest({ itemType: "reference-item", limit: 3 });
      expect(first.ok && first.value.rows.map((r) => r.itemKey)).toEqual([
        "gst-rate/a",
        "gst-rate/b",
        "gst-rate/c",
      ]);
      const next = first.ok ? first.value.next : undefined;
      expect(next).toBe("gst-rate/c");
      const second = await store.listLatest({ itemType: "reference-item", limit: 3, after: next });
      expect(second.ok && second.value.rows.map((r) => r.itemKey)).toEqual(["gst-rate/d"]);
      expect(second.ok && second.value.next).toBeUndefined();
    });

    it("filters the latest revisions by key prefix inside the query, with paging (CN-IU8)", async () => {
      await open();
      const made = await applyEdits(store, [
        refAdd("irdai-list-ii", "a", { name: "Synthetic a" }),
        refAdd("irdai-list-ii", "b", { name: "Synthetic b" }),
        refAdd("irdai-list-ii", "c", { name: "Synthetic c" }),
        refAdd("irdai-list-iii", "a", { name: "Synthetic iii" }),
      ]);
      expect(made.published.ok).toBe(true);
      const first = await store.listLatest({
        itemType: "reference-item",
        limit: 2,
        keyPrefix: "irdai-list-ii/",
      });
      expect(first.ok && first.value.rows.map((r) => r.itemKey)).toEqual([
        "irdai-list-ii/a",
        "irdai-list-ii/b",
      ]);
      const next = first.ok ? first.value.next : undefined;
      const second = await store.listLatest({
        itemType: "reference-item",
        limit: 2,
        after: next,
        keyPrefix: "irdai-list-ii/",
      });
      expect(second.ok && second.value.rows.map((r) => r.itemKey)).toEqual(["irdai-list-ii/c"]);
      expect(second.ok && second.value.next).toBeUndefined();
      // A prefix is matched literally: `%` and `_` are not patterns.
      for (const keyPrefix of ["irdai%", "irdai_list"]) {
        const literal = await store.listLatest({
          itemType: "reference-item",
          limit: 10,
          keyPrefix,
        });
        expect(literal.ok && literal.value.rows).toEqual([]);
      }
    });

    it("reads revisions by exact number; a missing one is absent (CN-IU4)", async () => {
      await open();
      await applyEdits(store, [refAdd("gst-rate", "a", { rate: 0.1 })]);
      await applyEdits(store, [refReplace("gst-rate", "a", 1, { rate: 0.2 })]);
      const found = await store.revisionsByNumber([
        { itemType: "reference-item", itemKey: "gst-rate/a", revision: 1 },
        { itemType: "reference-item", itemKey: "gst-rate/a", revision: 2 },
        { itemType: "reference-item", itemKey: "gst-rate/a", revision: 3 },
        { itemType: "reference-item", itemKey: "gst-rate/none", revision: 1 },
      ]);
      expect(found.ok).toBe(true);
      if (!found.ok) return;
      expect([...found.value.keys()].sort()).toEqual([
        "reference-item|gst-rate/a|1",
        "reference-item|gst-rate/a|2",
      ]);
      expect(found.value.get("reference-item|gst-rate/a|1")?.value).toEqual({
        value: { rate: 0.1 },
      });
      expect(found.value.get("reference-item|gst-rate/a|2")?.value).toEqual({
        value: { rate: 0.2 },
      });
      const none = await store.revisionsByNumber([]);
      expect(none.ok && none.value.size).toBe(0);
    });

    it("lets one writer at a time: a second writer waits, then answers LIBRARY_BUSY (NFR3.4)", async () => {
      await open({ lockWaitMs: 150, transactionMs: 90_000 });
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let entered!: () => void;
      const inside = new Promise<void>((resolve) => (entered = resolve));
      const first = store.withLibraryLock(async () => {
        entered();
        await held;
        return { ok: true as const, value: "first" };
      });
      await inside;
      const second = await store.withLibraryLock(async () => ({
        ok: true as const,
        value: "second",
      }));
      expect(second).toMatchObject({ ok: false, error: { code: "LIBRARY_BUSY" } });
      release();
      expect(await first).toEqual({ ok: true, value: "first" });
      const third = await store.withLibraryLock(async () => ({
        ok: true as const,
        value: "third",
      }));
      expect(third).toEqual({ ok: true, value: "third" });
    });

    it("serialises two approvals made at once: both succeed, with versions 1 and 2", async () => {
      await open({ lockWaitMs: 5_000, transactionMs: 90_000 });
      const [a, b] = await Promise.all([
        applyEdits(store, [refAdd("gst-rate", "a", { rate: 0.1 })]),
        applyEdits(store, [refAdd("gst-rate", "b", { rate: 0.1 })]),
      ]);
      const numbers = [a, b].map((r) => (r.published.ok ? r.published.value.number : 0)).sort();
      expect(numbers).toEqual([1, 2]);
    });

    it("stops a transaction that runs past its limit and applies nothing", async () => {
      await open({ lockWaitMs: 1_000, transactionMs: 60 });
      const change = proposed();
      await store.saveProposedChange(change);
      const result = await store.withLibraryLock(async (tx) => {
        const v = await tx.insertVersion({
          number: 1,
          publishedAt: NOW.toISOString(),
          changeId: change.changeId,
          chainHash: "c".repeat(64),
        });
        if (!v.ok) return v;
        await sleep(120);
        return tx.insertRevisions(1, [
          {
            itemType: "labelling-settings",
            itemKey: "settings",
            revision: 1,
            value: { complexCategories: [], medicalNecessityIsComplex: true },
            ended: false,
            source: "s",
            effectiveFrom: "2026-01-01",
            owner: BUILDER,
            reviewDate: "2027-01-01",
          },
        ]);
      });
      expect(result).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
      expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
    });

    it("holds the labelling settings as a single item with revisions", async () => {
      await open();
      await applyEdits(store, [labellingAdd()]);
      const page = await store.listLatest({ itemType: "labelling-settings", limit: 10 });
      expect(page.ok && page.value.rows.map((r) => r.itemKey)).toEqual(["settings"]);
    });

    it("answers a change that does not exist with no value, not an error", async () => {
      await open();
      const missing = await store.getChange(newId("ChangeId") as ChangeId);
      expect(missing).toEqual({ ok: true, value: undefined });
    });
  });
}
