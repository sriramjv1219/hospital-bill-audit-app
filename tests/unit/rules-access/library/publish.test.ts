// Step 8: applying a change as one version (W3 steps 4 and 5; BR2.5, BR3.2, BR3.3, BR5.1, BR5.11).
import { newId } from "@/contracts/server/ids/newId";
import { publishChange } from "@/units/rules-access/library/publish";
import { planRevisions } from "@/units/rules-access/library/planRevisions";
import { ORDINARY_EDIT_RULES } from "@/units/rules-access/model/editValidation";
import { RuleChange, type ItemEdit, type StoredRevision } from "@/units/rules-access/model/library";
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";
import {
  BUILDER,
  FOUNDER,
  NOW,
  applyEdits,
  labellingAdd,
  provenance,
  refAdd,
  refReplace,
} from "../helpers";

async function propose(store: InMemoryRulesAccessStore, edits: ItemEdit[]) {
  const change = RuleChange.parse({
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
  await store.saveProposedChange(change);
  return change.changeId;
}
const approve = (
  store: InMemoryRulesAccessStore,
  changeId: ReturnType<typeof newId<"ChangeId">>,
  by = BUILDER,
  reason?: string,
) =>
  publishChange(
    store,
    { changeId, approvedBy: by, ...(reason ? { selfApprovalReason: reason } : {}), now: NOW },
    ORDINARY_EDIT_RULES,
  );

describe("approving a change (W3)", () => {
  it("stores every edit as the next revision under one new version and returns its label (BR3.5)", async () => {
    const store = new InMemoryRulesAccessStore();
    const id = await propose(store, [
      refAdd("gst-rate", "a", { rate: 0.1 }),
      refAdd("gst-rate", "b", { rate: 0.2 }),
      labellingAdd(),
    ]);
    const done = await approve(store, id, BUILDER, "launch tidy-up");
    expect(done).toEqual({
      ok: true,
      value: { number: 1, label: "1.2026-12-02", publishedAt: NOW.toISOString() },
    });
    const rows = await store.snapshotRows(1, "2026-12-31");
    expect(
      rows.ok && rows.value.rows.map((r) => [r.itemKey, r.revision, r.libraryVersion]),
    ).toEqual(
      expect.arrayContaining([
        ["gst-rate/a", 1, 1],
        ["gst-rate/b", 1, 1],
        ["settings", 1, 1],
      ]),
    );
  });

  it("S6: a self-approval needs a reason; with one, the record shows a self-approval (BR3.3)", async () => {
    const store = new InMemoryRulesAccessStore();
    const id = await propose(store, [refAdd("gst-rate", "a", { rate: 0.1 })]);
    expect(await approve(store, id)).toMatchObject({
      ok: false,
      error: { code: "MISSING_PROVENANCE" },
    });
    expect(
      (await store.getChange(id)).ok &&
        ((await store.getChange(id)) as { value: { status: string } }).value.status,
    ).toBe("proposed");
    expect((await approve(store, id, BUILDER, "launch tidy-up")).ok).toBe(true);
    const change = await store.getChange(id);
    expect(change.ok && change.value).toMatchObject({
      selfApproved: true,
      selfApprovalReason: "launch tidy-up",
    });
  });

  it("another approver needs no reason and the change is not a self-approval", async () => {
    const store = new InMemoryRulesAccessStore();
    const id = await propose(store, [refAdd("gst-rate", "a", { rate: 0.1 })]);
    expect((await approve(store, id, FOUNDER)).ok).toBe(true);
    const change = await store.getChange(id);
    expect(change.ok && change.value).toMatchObject({ selfApproved: false, approvedBy: FOUNDER });
  });

  it("S5: two changes to one item: the second becomes stale and revision 2 is not overwritten (BR3.2)", async () => {
    const store = new InMemoryRulesAccessStore();
    await applyEdits(store, [refAdd("gst-rate", "x", { rate: 0.1 })]);
    const first = await propose(store, [refReplace("gst-rate", "x", 1, { rate: 0.2 })]);
    const second = await propose(store, [refReplace("gst-rate", "x", 1, { rate: 0.3 })]);
    expect((await approve(store, first, BUILDER, "r")).ok).toBe(true);
    expect(await approve(store, second, BUILDER, "r")).toMatchObject({
      ok: false,
      error: { code: "NOT_APPROVED" },
    });
    const closed = await store.getChange(second);
    expect(closed.ok && closed.value).toMatchObject({
      status: "stale",
      closedReason: "item-changed-since",
    });
    const rows = await store.snapshotRows(9, "2026-12-31");
    const x = rows.ok ? rows.value.rows.filter((r) => r.itemKey === "gst-rate/x") : [];
    expect(x.map((r) => [r.revision, (r.value.value as { rate: number }).rate])).toEqual([
      [1, 0.1],
      [2, 0.2],
    ]);
    // A closed change cannot be approved again (BR2.7), and a stale one still holds no version.
    expect(await approve(store, second, BUILDER, "r")).toMatchObject({
      ok: false,
      error: { code: "NOT_APPROVED" },
    });
    const top = await store.latestVersion();
    expect(top.ok && top.value?.number).toBe(2);
  });

  it("an add for an item that now exists is stale", async () => {
    const store = new InMemoryRulesAccessStore();
    const id = await propose(store, [refAdd("gst-rate", "x", { rate: 0.1 })]);
    await applyEdits(store, [refAdd("gst-rate", "x", { rate: 0.5 })]);
    expect(await approve(store, id, BUILDER, "r")).toMatchObject({
      ok: false,
      error: { code: "NOT_APPROVED" },
    });
  });

  it("an edit no longer valid makes the whole change stale, applying nothing (BR3.2, BR2.5)", async () => {
    const store = new InMemoryRulesAccessStore();
    const id = await propose(store, [
      refAdd("gst-rate", "ok", { rate: 0.1 }),
      refAdd("gst-rate", "bad", { rate: 9 }),
    ]);
    expect(await approve(store, id, BUILDER, "r")).toMatchObject({
      ok: false,
      error: { code: "NOT_APPROVED" },
    });
    const closed = await store.getChange(id);
    expect(closed.ok && closed.value).toMatchObject({
      status: "stale",
      closedReason: "invalid-since",
    });
    expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
  });

  it("an unknown change is NOT_FOUND", async () => {
    const store = new InMemoryRulesAccessStore();
    expect(await approve(store, newId("ChangeId"), BUILDER, "r")).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
  });

  it("BR5.11: refuses a change that would push an IRDAI list past 1,000, and accepts exactly 1,000", async () => {
    const store = new InMemoryRulesAccessStore();
    const items = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        refAdd("irdai-list-ii", `item-${i}`, { name: `Item ${i}` }),
      );
    const over = await propose(store, items(1001));
    expect(await approve(store, over, BUILDER, "r")).toMatchObject({
      ok: false,
      error: { code: "NOT_APPROVED", reason: expect.stringContaining("would not parse") },
    });
    expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
    const exact = await propose(store, items(1000));
    expect((await approve(store, exact, BUILDER, "r")).ok).toBe(true);
    const more = await propose(store, [refAdd("irdai-list-ii", "one-more", { name: "One more" })]);
    expect((await approve(store, more, BUILDER, "r")).ok).toBe(false);
  });

  it("gives each version a chain hash that depends on the one before (reliability design 2)", async () => {
    const a = new InMemoryRulesAccessStore();
    const b = new InMemoryRulesAccessStore();
    // Same second change, different first change: the chain hash of version 2 differs.
    const sameSecond = (store: InMemoryRulesAccessStore) =>
      applyEdits(store, [refAdd("gst-rate", "same", { rate: 0.1 })]);
    await applyEdits(a, [refAdd("gst-rate", "first-a", { rate: 0.1 })]);
    await applyEdits(b, [refAdd("gst-rate", "first-b", { rate: 0.1 })]);
    await sameSecond(a);
    await sameSecond(b);
    const hashes = await Promise.all([a, b].map((s) => s.versions([2])));
    const [ha, hb] = hashes.map((h) => (h.ok ? h.value[0].chainHash : ""));
    expect(ha).toMatch(/^[0-9a-f]{64}$/);
    expect(ha).not.toBe(hb);
  });
});

describe("planning revisions (BR1.4, BR1.5)", () => {
  const prev = (over: Partial<StoredRevision>): StoredRevision => ({
    itemType: "reference-item",
    itemKey: "gst-rate/k",
    revision: 3,
    value: { value: { rate: 0.1 } },
    ended: false,
    source: "old source",
    effectiveFrom: "2026-01-01",
    owner: BUILDER,
    reviewDate: "2026-03-01",
    libraryVersion: 3,
    ...over,
  });
  const key = "reference-item|gst-rate/k";

  it("an end keeps the value and provenance, starts on its day, and never lets the review date precede it", () => {
    const edit: ItemEdit = {
      targetType: "reference-item",
      targetKey: "gst-rate/k",
      operation: "end",
      beforeRevision: 3,
      endOn: "2026-09-01",
    };
    const plan = planRevisions(
      [edit],
      new Map([[key, 3]]),
      new Map([[key, prev({})]]),
      ORDINARY_EDIT_RULES,
    );
    expect(plan).toMatchObject({ ok: true });
    if (!plan.ok) return;
    expect(plan.revisions[0]).toMatchObject({
      revision: 4,
      ended: true,
      effectiveFrom: "2026-09-01",
      reviewDate: "2026-09-01",
      source: "old source",
      value: { value: { rate: 0.1 } },
    });
  });

  it("an end of an item that is gone is invalid-since; a replace of the wrong revision is item-changed-since", () => {
    const end: ItemEdit = {
      targetType: "reference-item",
      targetKey: "gst-rate/k",
      operation: "end",
      beforeRevision: 3,
      endOn: "2026-09-01",
    };
    expect(planRevisions([end], new Map([[key, 3]]), new Map(), ORDINARY_EDIT_RULES)).toMatchObject(
      { ok: false, closedReason: "invalid-since" },
    );
    const replace = refReplace("gst-rate", "k", 2, { rate: 0.2 });
    expect(
      planRevisions([replace], new Map([[key, 3]]), new Map(), ORDINARY_EDIT_RULES),
    ).toMatchObject({ ok: false, closedReason: "item-changed-since" });
    expect(
      planRevisions(
        [refAdd("gst-rate", "k", { rate: 0.2 })],
        new Map([[key, 3]]),
        new Map(),
        ORDINARY_EDIT_RULES,
      ),
    ).toMatchObject({ ok: false, closedReason: "item-changed-since" });
  });

  it("a replace is the next revision with its own provenance", () => {
    const replace = refReplace(
      "gst-rate",
      "k",
      3,
      { rate: 0.2 },
      {},
      { source: "new source", reviewDate: "2028-01-01" },
    );
    const plan = planRevisions([replace], new Map([[key, 3]]), new Map(), ORDINARY_EDIT_RULES);
    expect(plan.ok && plan.revisions[0]).toMatchObject({
      revision: 4,
      source: "new source",
      reviewDate: "2028-01-01",
      ended: false,
    });
    expect(provenance().owner).toBe(BUILDER);
  });
});
