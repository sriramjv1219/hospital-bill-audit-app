// Steps 9 to 12 (database job): the launch data path against real PostgreSQL: the sample files load
// through the same import and approval path, the snapshot is byte-for-byte what the in-memory store
// gives, a rebuilt label is stable, and the builder's commands behave. Synthetic data only.
import { createRulesAccess } from "@/units/rules-access";
import { canonicalJson } from "@/units/rules-access/library/canonicalJson";
import { runLargeImport, runLaunchLoad } from "@/units/rules-access/setup/commands";
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";
import { PgRulesAccessStore } from "@/units/rules-access/store/pgStore";
import { RulesLibrary } from "@/units/rules-access/library/rulesLibrary";
import { readTestSnapshot } from "./snapshotHelper";
import {
  SAMPLE_FILES,
  SAMPLE_STAFF_ID,
  loadSampleLibrary,
  sampleBytes,
} from "../../fixtures/synthetic/rules-access/sampleLibrary";
import { BUILDER, NOW } from "../../unit/rules-access/helpers";
import { createTestDatabase, describeDb, type TestDatabase } from "./dbHarness";

describeDb("the launch data path on PostgreSQL", () => {
  let db: TestDatabase;
  let store: PgRulesAccessStore;
  beforeEach(async () => {
    db = await createTestDatabase();
    store = new PgRulesAccessStore({ connectionString: db.url, max: 6 });
  });
  afterEach(async () => {
    await store.close();
    await db.drop();
  });

  it("loads the sample files and gives exactly the snapshot the in-memory store gives", async () => {
    const unit = createRulesAccess({ store, now: () => NOW });
    const loaded = await loadSampleLibrary(unit, { fixtureStates: false, now: NOW });
    expect(loaded).toMatchObject({ ok: true });
    const memory = createRulesAccess({ store: new InMemoryRulesAccessStore(), now: () => NOW });
    await loadSampleLibrary(memory, { fixtureStates: false, now: NOW });
    const a = await unit.snapshotAt({
      ruleLibraryVersion: `${SAMPLE_FILES.length + 2}.2026-12-02`,
    });
    const b = await memory.snapshotAt({
      ruleLibraryVersion: `${SAMPLE_FILES.length + 2}.2026-12-02`,
    });
    expect(a.ok && b.ok).toBe(true);
    // Promotion IDs differ between runs only when states are asked for; shadow-only states match exactly.
    expect(canonicalJson(a.ok && a.value)).toBe(canonicalJson(b.ok && b.value));
  });

  it("pins, rebuilds from a cold process byte for byte, and leaves every version in order (BR5.1, BR5.3)", async () => {
    const unit = createRulesAccess({ store, now: () => NOW });
    await loadSampleLibrary(unit, { now: NOW });
    const pinned = await unit.pinSnapshot();
    if (!pinned.ok) throw new Error("pin");
    expect(pinned.value.snapshot.ruleLibraryVersion).toBe("8.2026-12-02");
    const cold = new RulesLibrary({ store, now: () => NOW });
    const again = await cold.at("8.2026-12-02");
    expect(canonicalJson(again.ok && again.value)).toBe(canonicalJson(pinned.value.snapshot));
    const versions = await store.versions([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(versions.ok && versions.value.map((v) => v.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(await readTestSnapshot(unit)).toBeDefined();
  });

  it("the builder's launch load refuses a database that already holds a version", async () => {
    const first = await runLaunchLoad(store, {
      files: SAMPLE_FILES.map(sampleBytes),
      staffId: SAMPLE_STAFF_ID,
      now: NOW,
      source: "SYNTHETIC - NOT REAL DATA (sample launch load)",
    });
    expect(first).toEqual({ exitCode: 0, lines: [expect.stringContaining("library version 8")] });
    const second = await runLaunchLoad(store, {
      files: [],
      staffId: SAMPLE_STAFF_ID,
      now: NOW,
      source: "x",
    });
    expect(second.exitCode).toBe(1);
    expect(second.lines[0]).toContain("already holds a version");
  });

  it("the large-import command proposes one change and applies nothing; a refusal lists items, never values", async () => {
    const ok = await runLargeImport(store, {
      bytes: sampleBytes("device-caps.json"),
      staffId: BUILDER,
      why: "synthetic large import",
      source: "SYNTHETIC - NOT REAL DATA",
    });
    expect(ok.exitCode).toBe(0);
    expect(ok.lines[0]).toMatch(/^large-import: proposed chg_[A-Za-z0-9_-]{22} with 2 edits$/);
    expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
    const refused = await runLargeImport(store, {
      bytes: new TextEncoder().encode(
        JSON.stringify({
          schemaVersion: 1,
          defaults: { source: "SYNTHETIC - NOT REAL DATA", owner: BUILDER },
          targetType: "reference-item",
          items: [
            {
              list: "nppa-device-cap",
              itemId: "bad",
              value: { capPaise: 1.5 },
              effectiveFrom: "2026-01-01",
              reviewDate: "2027-01-01",
            },
          ],
        }),
      ),
      staffId: BUILDER,
      why: "w",
      source: "s",
    });
    expect(refused.exitCode).toBe(1);
    expect(refused.lines.join("\n")).toContain("item 0 (nppa-device-cap/bad) value.capPaise");
    expect(refused.lines.join("\n")).not.toContain("1.5");
  });

  it("an import is only a proposal: the stored change is proposed and the library is unchanged", async () => {
    const unit = createRulesAccess({ store, now: () => NOW });
    const proposed = await unit.importFile(
      sampleBytes("nppa-ceilings.json"),
      { channel: "web" },
      { staffId: BUILDER, why: "synthetic", source: "SYNTHETIC - NOT REAL DATA" },
    );
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;
    const stored = await store.getChange(proposed.value.changeId);
    expect(stored.ok && stored.value).toMatchObject({ status: "proposed", kind: "import" });
    expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
    expect(await unit.pinSnapshot()).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});
