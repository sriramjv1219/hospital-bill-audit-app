// Step 8: snapshots and pins (W1; BR1.6, BR5.1 to BR5.10): the same label gives the same bytes,
// pinning never writes, the one-hour fallback, and the business scenarios of the functional spec.
// Synthetic data only.
import fc from "fast-check";
import type { StaffId } from "@/contracts/types/ids";
import { RuleSnapshot } from "@/contracts/server/schemas/shapes";
import { CatalogueContent, ReferenceItems } from "@/contracts/server/schemas/snapshotContent";
import { formatLabel, parseLabel } from "@/units/rules-access/library/time";
import { canonicalJson } from "@/units/rules-access/library/canonicalJson";
import { RulesLibrary } from "@/units/rules-access/library/rulesLibrary";
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";
import {
  BUILDER,
  NOW,
  applyEdits,
  clock,
  labellingAdd,
  provenance,
  refAdd,
  refReplace,
} from "../helpers";

const bytes = (r: { ok: boolean; value?: unknown }) => canonicalJson(r.value);

function fresh(start: Date = NOW) {
  const store = new InMemoryRulesAccessStore();
  const time = clock(start);
  const library = new RulesLibrary({ store, now: time.now });
  return { store, time, library };
}

const price = (paise: number) => ({ ceilingPaisePerUnit: paise });
const ceilingOf = (snapshot: unknown, key: string) =>
  (
    snapshot as {
      referenceItems: { nppaCeilings: Record<string, { ceilingPaisePerUnit: number }> };
    }
  ).referenceItems.nppaCeilings[key]?.ceilingPaisePerUnit;

describe("pinning (W1; BR5.2, BR5.4, BR5.5)", () => {
  it("is refused on an empty library, and creates no version (BR5.5)", async () => {
    const { store, library } = fresh();
    const pinned = await library.pin();
    expect(pinned).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
  });

  it("is refused until the labelling settings exist (BR5.4), then gives number.day", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [refAdd("nppa-ceiling", "k", price(100), { unit: "tablet" })]);
    expect(await library.pin()).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND", reason: "labelling settings not set" },
    });
    await applyEdits(store, [labellingAdd()]);
    const pinned = await library.pin();
    expect(pinned.ok && pinned.value.snapshot.ruleLibraryVersion).toBe("2.2026-12-02");
    expect(pinned.ok && pinned.value.usedFallback).toBe(false);
  });

  it("uses the IST day for the label (BR5.2)", async () => {
    const { store, time, library } = fresh();
    await applyEdits(store, [labellingAdd()]);
    time.set(new Date("2026-12-02T18:29:00Z"));
    const before = await library.pin();
    expect(before.ok && before.value.snapshot.ruleLibraryVersion).toBe("1.2026-12-02");
    time.set(new Date("2026-12-02T18:31:00Z"));
    const after = await library.pin();
    expect(after.ok && after.value.snapshot.ruleLibraryVersion).toBe("1.2026-12-03");
  });

  it("never writes: pinning twice leaves the version count alone (BR5.5)", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [labellingAdd()]);
    await library.pin();
    await library.pin();
    const latest = await store.latestVersion();
    expect(latest.ok && latest.value?.number).toBe(1);
  });

  it("serves a repeat pin from the cache with one small read of the latest number (NFR1.1)", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [labellingAdd()]);
    const spy = jest.spyOn(store, "snapshotRows");
    await library.pin();
    await library.pin();
    await library.pin();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("shares one build between concurrent pins of the same label", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [labellingAdd()]);
    const spy = jest.spyOn(store, "snapshotRows");
    const results = await Promise.all([library.pin(), library.pin(), library.pin(), library.pin()]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("warms up the latest label at start and survives a store that is down", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [labellingAdd()]);
    await library.warmUp();
    expect(library.snapshotCache.labels()).toEqual(["1.2026-12-02"]);
    const cold = new RulesLibrary({ store, now: () => NOW });
    store.down = true;
    await expect(cold.warmUp()).resolves.toBeUndefined();
  });
});

describe("the one-hour fallback (reliability design 1; NFR3.1)", () => {
  it("serves the label pinSnapshot last returned when the store is down, for under an hour", async () => {
    const { store, time, library } = fresh();
    await applyEdits(store, [labellingAdd()]);
    const first = await library.pin();
    store.down = true;
    time.advance(59 * 60_000);
    const fallback = await library.pin();
    expect(fallback.ok && fallback.value.usedFallback).toBe(true);
    expect(fallback.ok && fallback.value.snapshot).toBe(first.ok && first.value.snapshot);
  });

  it("refuses at an hour, and for a worker that has pinned nothing", async () => {
    const { store, time, library } = fresh();
    await applyEdits(store, [labellingAdd()]);
    await library.pin();
    store.down = true;
    time.advance(60 * 60_000);
    expect(await library.pin()).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
    const coldWorker = new RulesLibrary({ store, now: time.now });
    expect(await coldWorker.pin()).toMatchObject({
      ok: false,
      error: { code: "STORE_UNAVAILABLE" },
    });
  });

  it("never uses a label built only for a re-run with snapshotAt", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [labellingAdd()]);
    await library.at("1.2026-12-02"); // a re-run, not a pin
    store.down = true;
    expect(await library.pin()).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
  });

  it("does not hide a failure that is not the store being down", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [refAdd("gst-rate", "a", { rate: 0.1 })]); // no labelling settings
    expect(await library.pin()).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    store.down = true;
    expect(await library.pin()).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
  });

  it("a snapshotAt for a cached label needs no store read at all", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [labellingAdd()]);
    await library.at("1.2026-12-02");
    store.down = true;
    expect((await library.at("1.2026-12-02")).ok).toBe(true);
  });
});

describe("rebuilding a label (BR5.3)", () => {
  it("refuses a label that is not a label, an unknown number, and a day outside the version's span", async () => {
    const { store, time, library } = fresh(new Date("2026-03-20T06:00:00Z"));
    await applyEdits(store, [labellingAdd()], { now: time.now() });
    time.set(new Date("2026-04-10T06:00:00Z"));
    await applyEdits(store, [refAdd("gst-rate", "a", { rate: 0.1 })], { now: time.now() });
    expect(await library.at("nonsense")).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(await library.at("9.2026-04-01")).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
    expect(await library.at("1.2026-03-19")).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
    expect(await library.at("1.2026-04-11")).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
    expect((await library.at("1.2026-04-10")).ok).toBe(true); // the day version 2 came out
    expect((await library.at("1.2026-03-20")).ok).toBe(true);
    expect((await library.at("2.2026-12-31")).ok).toBe(true); // no later version yet
  });

  it("gives the same bytes from a cold process as from the one that built it", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [
      labellingAdd(),
      refAdd("gst-rate", "a", { rate: 0.1 }),
      refAdd("gst-rate", "b", { rate: 0.2 }),
    ]);
    const a = await library.at("1.2026-12-02");
    const cold = new RulesLibrary({ store, now: () => NOW });
    expect(bytes(await cold.at("1.2026-12-02"))).toBe(bytes(a));
  });

  it("keeps an earlier label's bytes whatever is approved later (property, NFR6.1)", async () => {
    const step = fc.record({
      key: fc.constantFrom("a", "b", "c", "d"),
      rate: fc.integer({ min: 0, max: 100 }),
      day: fc.integer({ min: 1, max: 28 }),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 6 }), async (steps) => {
        const { store } = fresh();
        await applyEdits(store, [labellingAdd()]);
        const tops = new Map<string, number>();
        const labels: { label: string; bytes: string }[] = [];
        const rebuild = new RulesLibrary({ store, now: () => NOW });
        for (const s of steps) {
          const key = `gst-rate/${s.key}`;
          const top = tops.get(key) ?? 0;
          const after = {
            value: { rate: s.rate / 100 },
            ...provenance({ effectiveFrom: `2026-02-${String(s.day).padStart(2, "0")}` }),
          };
          const edit =
            top === 0
              ? {
                  targetType: "reference-item" as const,
                  targetKey: key,
                  operation: "add" as const,
                  after,
                }
              : {
                  targetType: "reference-item" as const,
                  targetKey: key,
                  operation: "replace" as const,
                  beforeRevision: top,
                  after,
                };
          const done = await applyEdits(store, [edit]);
          expect(done.published.ok).toBe(true);
          tops.set(key, top + 1);
          const n = done.published.ok ? done.published.value.number : 0;
          const label = `${n}.2026-12-02`;
          const built = await new RulesLibrary({ store, now: () => NOW }).at(label);
          labels.push({ label, bytes: bytes(built) });
        }
        for (const { label, bytes: before } of labels) {
          expect(bytes(await rebuild.at(label))).toBe(before);
          expect(bytes(await new RulesLibrary({ store, now: () => NOW }).at(label))).toBe(before);
        }
      }),
      { numRuns: 25 },
    );
  });

  it("reads stored rows only: a stored check no longer declared still rebuilds, and no declared check without a row appears (BR4.3, BR5.3)", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [labellingAdd()]);
    // A check that was declared when the label was made and has since left the declarations.
    const { newId } = await import("@/contracts/server/ids/newId");
    const { RuleChange } = await import("@/units/rules-access/model/library");
    const retired = RuleChange.parse({
      changeId: newId("ChangeId"),
      kind: "declaration-sync",
      status: "proposed",
      edits: [
        { targetType: "check", targetKey: "chk_old-retired", operation: "add", after: { a: 1 } },
      ],
      why: "sync",
      source: "SYNTHETIC - NOT REAL DATA",
      proposedBy: BUILDER,
      proposedAt: NOW.toISOString(),
      selfApproved: false,
    });
    await store.saveProposedChange(retired);
    await store.withLibraryLock(async (tx) => {
      await tx.closeChange(retired.changeId, {
        status: "approved",
        approvedBy: BUILDER,
        approvedAt: NOW.toISOString(),
        selfApproved: true,
        selfApprovalReason: "t",
        libraryVersion: 2,
      });
      await tx.insertVersion({
        number: 2,
        publishedAt: NOW.toISOString(),
        changeId: retired.changeId,
        chainHash: "d".repeat(64),
      });
      return tx.insertRevisions(2, [
        {
          itemType: "check",
          itemKey: "chk_old-retired",
          revision: 1,
          value: { name: "Old", family: "CAL", state: "shadow", thresholds: {} },
          ended: false,
          source: "s",
          effectiveFrom: "2026-01-01",
          owner: BUILDER,
          reviewDate: "2027-01-01",
        },
      ]);
    });
    const snapshot = await library.at("2.2026-12-02");
    expect(snapshot.ok && snapshot.value.checks.map((c) => c.checkId)).toEqual(["chk_old-retired"]);
  });

  it("publishes the version each list last changed at, the three IRDAI lists sharing one key (BR5.4)", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [labellingAdd()]); // 1
    await applyEdits(store, [refAdd("gst-rate", "a", { rate: 0.1 })]); // 2
    await applyEdits(store, [refAdd("irdai-list-ii", "i2", { name: "Item two" })]); // 3
    await applyEdits(store, [refAdd("irdai-list-iv", "i4", { name: "Item four" })]); // 4
    await applyEdits(store, [refAdd("nppa-device-cap", "c", { capPaise: 5 })]); // 5
    const snapshot = await library.at("5.2026-12-02");
    expect(snapshot.ok && snapshot.value.referenceDataVersions).toEqual({
      "gst-rate": "2",
      "irdai-lists": "4",
      "nppa-device-cap": "5",
    });
    const old = await library.at("3.2026-12-02");
    expect(old.ok && old.value.referenceDataVersions).toEqual({
      "gst-rate": "2",
      "irdai-lists": "3",
    });
  });

  it("returns the grievance timelines of a label, in key order, and none for a label without them (BR5.10)", async () => {
    const { store, unit } = (await import("../helpers")).freshUnit();
    await applyEdits(store, [
      labellingAdd(),
      refAdd("grievance-timeline", "2-patient-relations", { step: "patient-relations", days: 15 }),
      refAdd("grievance-timeline", "1-billing-desk", { step: "billing-desk", days: 7 }),
    ]);
    const timelines = await unit.grievanceTimelines({ ruleLibraryVersion: "1.2026-12-02" });
    expect(timelines).toEqual({
      ok: true,
      value: [
        { step: "billing-desk", days: 7 },
        { step: "patient-relations", days: 15 },
      ],
    });
    expect(await unit.grievanceTimelines({ ruleLibraryVersion: "7.2026-12-02" })).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
  });
});

describe("business scenarios (functional-spec section 13)", () => {
  it("S3: a dated price revision shows from its day, and an old label still gives the old price", async () => {
    const { store, time, library } = fresh(new Date("2026-03-01T06:00:00Z"));
    await applyEdits(
      store,
      [labellingAdd(), refAdd("nppa-ceiling", "p", price(100), { unit: "tablet" })],
      { now: time.now() },
    ); // v1
    time.set(new Date("2026-03-20T06:00:00Z"));
    await applyEdits(
      store,
      [
        refReplace(
          "nppa-ceiling",
          "p",
          1,
          price(120),
          { unit: "tablet" },
          { effectiveFrom: "2026-04-01" },
        ),
      ],
      { now: time.now() },
    ); // v2
    const march = await library.at("2.2026-03-25");
    const april = await library.at("2.2026-04-01");
    expect(ceilingOf(march.ok && march.value, "p")).toBe(100);
    expect(ceilingOf(april.ok && april.value, "p")).toBe(120);
    time.set(new Date("2026-05-10T06:00:00Z"));
    const again = new RulesLibrary({ store, now: time.now });
    const inMay = await again.at("2.2026-03-25");
    expect(ceilingOf(inMay.ok && inMay.value, "p")).toBe(100);
  });

  it("S4: a change approved while a run is in progress changes nothing for that run; the next pin has it (BR5.7, BR5.8)", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [
      labellingAdd(),
      refAdd("nppa-ceiling", "p", price(100), { unit: "tablet" }),
    ]);
    const run = await library.pin();
    if (!run.ok) throw new Error("pin");
    await applyEdits(store, [
      refReplace(
        "nppa-ceiling",
        "p",
        1,
        price(150),
        { unit: "tablet" },
        { effectiveFrom: "2026-12-02" },
      ),
    ]);
    const reread = await library.at(run.value.snapshot.ruleLibraryVersion);
    expect(bytes(reread)).toBe(canonicalJson(run.value.snapshot));
    const next = await library.pin();
    expect(next.ok && next.value.snapshot.ruleLibraryVersion).toBe("2.2026-12-02");
    expect(ceilingOf(next.ok && next.value.snapshot, "p")).toBe(150);
  });

  it("S19: a back-dated correction wins today, and a scheduled price still starts on its day (BR1.6, BR1.9)", async () => {
    const { store, library } = fresh(new Date("2026-03-10T06:00:00Z"));
    const now = () => new Date("2026-03-10T06:00:00Z");
    await applyEdits(
      store,
      [
        labellingAdd(),
        refAdd("nppa-ceiling", "p", price(100), { unit: "u" }, { effectiveFrom: "2026-01-01" }),
      ],
      { now: now() },
    ); // 100
    await applyEdits(
      store,
      [
        refReplace(
          "nppa-ceiling",
          "p",
          1,
          price(120),
          { unit: "u" },
          { effectiveFrom: "2026-04-01" },
        ),
      ],
      { now: now() },
    ); // 120 from 1 April
    await applyEdits(
      store,
      [
        refReplace(
          "nppa-ceiling",
          "p",
          2,
          price(90),
          { unit: "u" },
          { effectiveFrom: "2026-01-01" },
        ),
      ],
      { now: now() },
    ); // correction: the 100 was 90
    const march = await library.at("3.2026-03-15");
    const april = await library.at("3.2026-04-02");
    expect(ceilingOf(march.ok && march.value, "p")).toBe(90);
    expect(ceilingOf(april.ok && april.value, "p")).toBe(120);
  });

  it("an ended item disappears from its day and a later replace revives it (BR1.5)", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [labellingAdd(), refAdd("gst-rate", "g", { rate: 0.1 })]);
    await applyEdits(store, [
      {
        targetType: "reference-item",
        targetKey: "gst-rate/g",
        operation: "end",
        beforeRevision: 1,
        endOn: "2026-06-01",
      },
    ]);
    const gone = await library.at("2.2026-12-02");
    const before = await library.at("1.2026-12-02");
    expect(gone.ok && (gone.value.referenceItems as { gstRates: object }).gstRates).toEqual({});
    expect(before.ok && (before.value.referenceItems as { gstRates: object }).gstRates).toEqual({
      g: 0.1,
    });
    await applyEdits(store, [
      refReplace("gst-rate", "g", 2, { rate: 0.18 }, {}, { effectiveFrom: "2026-09-01" }),
    ]);
    const back = await library.at("3.2026-12-02");
    expect(back.ok && (back.value.referenceItems as { gstRates: object }).gstRates).toEqual({
      g: 0.18,
    });
    const history = await store.snapshotRows(3, "2026-12-31");
    expect(history.ok && history.value.rows.filter((r) => r.itemKey === "gst-rate/g")).toHaveLength(
      3,
    );
  });

  it("S15-like: an item past its review date still appears in the snapshot (BR7.1)", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [
      labellingAdd(),
      refAdd("nppa-device-cap", "c", { capPaise: 7 }, {}, { reviewDate: "2026-02-01" }),
    ]);
    const snapshot = await library.at("1.2026-12-02");
    expect(
      (snapshot.ok && (snapshot.value.referenceItems as { deviceCaps: object }).deviceCaps) || {},
    ).toEqual({ c: { capPaise: 7 } });
  });
});

describe("who owns the proposal does not leak into the snapshot", () => {
  it("publishes no owner, source or review date, only the values (NFR8, BR5.4)", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [
      labellingAdd(),
      refAdd("gst-rate", "a", { rate: 0.1 }, {}, { source: "CANARY-SOURCE-1" }),
    ]);
    const snapshot = await library.at("1.2026-12-02");
    const text = canonicalJson(snapshot.ok && snapshot.value);
    expect(text).not.toContain("CANARY-SOURCE-1");
    expect(text).not.toContain(BUILDER as StaffId);
  });
});

describe("labels and the shared reading shapes", () => {
  it("a label round-trips for any number and real day (property)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 999_999_999 }),
        fc.date({ min: new Date("2000-01-01"), max: new Date("2099-12-31"), noInvalidDate: true }),
        (number, date) => {
          const day = date.toISOString().slice(0, 10);
          const label = formatLabel(number, day);
          expect(label).toMatch(/^[A-Za-z0-9.-]+$/);
          expect(parseLabel(label)).toEqual({ number, day });
        },
      ),
      { numRuns: 200 },
    );
  });

  it("the published snapshot parses with the contracts schemas alone (the cross-check of BR5.4, BR5.11)", async () => {
    const { store, library } = fresh();
    await applyEdits(store, [
      labellingAdd(),
      refAdd("nppa-ceiling", "k", price(100), { unit: "tablet" }),
      refAdd("irdai-list-iii", "n", { name: "Synthetic item" }),
      refAdd("grievance-timeline", "1-a", { step: "billing-desk", days: 7 }),
      refAdd("abbreviation", "inj", { expansion: "injection" }),
    ]);
    const snapshot = await library.at("1.2026-12-02");
    if (!snapshot.ok) throw new Error("build");
    expect(RuleSnapshot.safeParse(snapshot.value).success).toBe(true);
    expect(CatalogueContent.safeParse(snapshot.value.catalogue).success).toBe(true);
    const items = ReferenceItems.safeParse(snapshot.value.referenceItems);
    expect(items.success).toBe(true);
    expect(items.success && items.data.irdaiLists.III).toEqual(["Synthetic item"]);
    expect(snapshot.value.schemaVersion).toBe(1);
    expect(snapshot.value.labellingSettings).toEqual({
      complexCategories: ["ICU/HDU"],
      medicalNecessityIsComplex: true,
    });
  });
});
