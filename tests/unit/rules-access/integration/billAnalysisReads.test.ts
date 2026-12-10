// The snapshot rules-access publishes from the synthetic sample files is read by bill-analysis's own
// reader (BR5.4; AC8.4.2), and the library gives the content its checks need (plan Step 10).
import type { CatalogueContent } from "@/contracts/server/schemas/snapshotContent";
import { RuleSnapshot } from "@/contracts/server/schemas/shapes";
import { readSnapshotContent } from "@/units/bill-analysis/model/snapshotContent";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import { loadSampleLibrary } from "../../../fixtures/synthetic/rules-access/sampleLibrary";
import { NOW, freshUnit } from "../helpers";

async function sampleSnapshot(fixtureStates: boolean) {
  const { unit } = freshUnit();
  const loaded = await loadSampleLibrary(unit, { fixtureStates, now: NOW });
  if (!loaded.ok) throw new Error(`load failed: ${loaded.error.code} ${loaded.error.reason}`);
  const pinned = await unit.pinSnapshot();
  if (!pinned.ok) throw new Error(`pin failed: ${pinned.error.code}`);
  return pinned.value.snapshot;
}

describe("the published snapshot and bill-analysis's reader", () => {
  it("parses as a RuleSnapshot and with bill-analysis's own readSnapshotContent", async () => {
    const snapshot = await sampleSnapshot(false);
    expect(RuleSnapshot.safeParse(snapshot).success).toBe(true);
    const content = readSnapshotContent(snapshot);
    expect(content.ok).toBe(true);
    if (!content.ok) return;
    expect(content.value.catalogue.entries.length).toBeGreaterThan(10);
    expect(content.value.referenceItems?.nppaCeilings["nppa-paracetamol-500-tab"]).toEqual({
      ceilingPaisePerUnit: 180,
      unit: "tablet",
    });
  });

  it("reproduces the content bill-analysis's fixture snapshot holds, list for list", async () => {
    const snapshot = await sampleSnapshot(true);
    const mine = snapshot.referenceItems as Record<string, unknown>;
    const theirs = FIXTURE_SNAPSHOT.referenceItems as Record<string, unknown>;
    for (const key of [
      "analysisSettings",
      "categories",
      "nppaCeilings",
      "deviceCaps",
      "irdaiLists",
      "itemProfileRestrictions",
      "typicalConsumableQuantities",
    ]) {
      expect(mine[key]).toEqual(theirs[key]);
    }
    // The sample also gives each ceiling and cap its own GST rate, which the price checks read.
    expect(mine.gstRates).toMatchObject(theirs.gstRates as object);
    // The library lists entries and rules in key order; the fixture lists them as written.
    const byId = (a: { entryId: string }, b: { entryId: string }) =>
      a.entryId < b.entryId ? -1 : 1;
    const mineCat = snapshot.catalogue as unknown as CatalogueContent;
    const theirCat = FIXTURE_SNAPSHOT.catalogue as unknown as CatalogueContent;
    expect(mineCat.entries).toEqual([...theirCat.entries].sort(byId));
    expect(mineCat.abbreviations).toEqual(theirCat.abbreviations);
    expect(new Set(mineCat.keywordRules.map((r) => JSON.stringify(r)))).toEqual(
      new Set(theirCat.keywordRules.map((r) => JSON.stringify(r))),
    );
    const states = (checks: { checkId: string; state: string }[]) =>
      checks.map((c) => `${c.checkId}:${c.state}`).sort();
    expect(states(snapshot.checks)).toEqual(states(FIXTURE_SNAPSHOT.checks));
  });

  it("holds every check in shadow when no state is asked for (a check goes live only by promotion)", async () => {
    const snapshot = await sampleSnapshot(false);
    expect(snapshot.checks).toHaveLength(33);
    expect(snapshot.checks.every((c) => c.state === "shadow")).toBe(true);
  });

  it("carries the grievance timelines the shared shape now allows", async () => {
    const snapshot = await sampleSnapshot(false);
    const items = snapshot.referenceItems as {
      grievanceTimelines?: { step: string; days: number }[];
    };
    // The six ladder step keys (change note CN-21; findings-report R-26).
    expect(items.grievanceTimelines).toHaveLength(6);
    expect(items.grievanceTimelines?.[0]).toEqual({ step: "billing-desk", days: 2 });
  });
});
