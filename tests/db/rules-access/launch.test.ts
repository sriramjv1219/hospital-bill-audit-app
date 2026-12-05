// Steps 9 to 12 (database job): the launch data path against real PostgreSQL: the sample files load
// through the same import and approval path, the snapshot is byte-for-byte what the in-memory store
// gives, a rebuilt label is stable, and the builder's commands behave. The large import and the
// launch load run as a named, active account with the role, and log on the command channel before
// they store anything (review R-01). Synthetic data only.
import type { Result } from "@/contracts/types/errors";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { fail } from "@/contracts/server/errors/result";
import { createRulesAccess } from "@/units/rules-access";
import type { AccessLogEntry } from "@/units/rules-access/model/access";
import { PgAccessStore } from "@/units/rules-access/store/pgAccessStore";
import { canonicalJson } from "@/units/rules-access/library/canonicalJson";
import { commandUnit, runLargeImport, runLaunchLoad } from "@/units/rules-access/setup/commands";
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

/** An access store whose log writes fail, as when the log table cannot be written (BR11.2). */
class FailingLogStore extends PgAccessStore {
  override async appendLog(_entry: AccessLogEntry): Promise<Result<void>> {
    void _entry;
    return fail("STORE_UNAVAILABLE", "synthetic log failure");
  }
}

describeDb("the launch data path on PostgreSQL", () => {
  let db: TestDatabase;
  let store: PgRulesAccessStore;
  let access: PgAccessStore;
  beforeEach(async () => {
    db = await createTestDatabase();
    store = new PgRulesAccessStore({ connectionString: db.url, max: 6 });
    access = new PgAccessStore({ connectionString: db.url, max: 2 });
  });
  afterEach(async () => {
    await store.close();
    await access.close();
    await db.drop();
  });

  /** Stores the builder account in PostgreSQL and answers a command unit over both stores. */
  async function builder(roles: StaffRole[] = ["ops", "domain-admin"], active = true) {
    const added = await access.withAccountsLock((tx) =>
      tx.insertAccount({
        staffId: SAMPLE_STAFF_ID,
        displayName: "Synthetic Builder",
        roles,
        issuer: "https://fake-provider.test",
        subject: "synthetic-db-builder",
        active,
        createdAt: NOW.toISOString(),
        ...(active ? {} : { deactivatedAt: NOW.toISOString() }),
      }),
    );
    if (!added.ok) throw new Error(`seed: ${added.error.code}`);
    return commandUnit(store, access);
  }

  const logged = async () => {
    const page = await access.readLog({ limit: 50 });
    return page.ok ? page.value.rows : [];
  };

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

  it("the builder's launch load logs each change first, and refuses a database that already holds a version", async () => {
    const unit = await builder();
    const first = await runLaunchLoad(
      store,
      {
        files: SAMPLE_FILES.map(sampleBytes),
        staffId: SAMPLE_STAFF_ID,
        now: NOW,
        source: "SYNTHETIC - NOT REAL DATA (sample launch load)",
      },
      unit,
    );
    expect(first).toEqual({ exitCode: 0, lines: [expect.stringContaining("library version 8")] });
    const entries = await logged();
    expect(entries).toHaveLength(8);
    expect(entries.every((e) => e.action === "write" && e.channel === "command")).toBe(true);
    const second = await runLaunchLoad(
      store,
      { files: [], staffId: SAMPLE_STAFF_ID, now: NOW, source: "x" },
      unit,
    );
    expect(second.exitCode).toBe(1);
    expect(second.lines[0]).toContain("already holds a version");
  });

  it("the large-import command proposes one change and applies nothing; a refusal lists items, never values", async () => {
    const unit = await builder(["domain-admin"]);
    const ok = await runLargeImport(unit, {
      bytes: sampleBytes("device-caps.json"),
      staffId: BUILDER,
      why: "synthetic large import",
      source: "SYNTHETIC - NOT REAL DATA",
    });
    expect(ok.exitCode).toBe(0);
    expect(ok.lines[0]).toMatch(/^large-import: proposed chg_[A-Za-z0-9_-]{22} with 2 edits$/);
    expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
    const changeId = ok.lines[0].match(/chg_[A-Za-z0-9_-]{22}/)?.[0];
    expect(await logged()).toEqual([
      expect.objectContaining({ targetId: changeId, action: "write", channel: "command" }),
    ]);
    const refused = await runLargeImport(unit, {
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
    const unit = await builder();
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
  it("refuses an inactive account and one without the role, on both commands, and stores nothing", async () => {
    for (const [roles, active] of [
      [["ops", "domain-admin"], false],
      [["ops"], true],
    ] as const) {
      const fresh = await createTestDatabase();
      const s = new PgRulesAccessStore({ connectionString: fresh.url, max: 2 });
      const a = new PgAccessStore({ connectionString: fresh.url, max: 2 });
      try {
        await a.withAccountsLock((tx) =>
          tx.insertAccount({
            staffId: SAMPLE_STAFF_ID,
            displayName: "Synthetic Builder",
            roles: [...roles],
            issuer: "https://fake-provider.test",
            subject: "synthetic-db-builder",
            active,
            createdAt: NOW.toISOString(),
            ...(active ? {} : { deactivatedAt: NOW.toISOString() }),
          }),
        );
        const unit = commandUnit(s, a);
        const imported = await runLargeImport(unit, {
          bytes: sampleBytes("device-caps.json"),
          staffId: SAMPLE_STAFF_ID,
          why: "w",
          source: "SYNTHETIC - NOT REAL DATA",
        });
        expect(imported.lines[0]).toContain("ROLE_DENIED");
        const loaded = await runLaunchLoad(
          s,
          { files: SAMPLE_FILES.map(sampleBytes), staffId: SAMPLE_STAFF_ID, now: NOW, source: "x" },
          unit,
        );
        expect(loaded.lines[0]).toContain("ROLE_DENIED");
        expect(await s.listChanges({ limit: 5 })).toMatchObject({ ok: true, value: { rows: [] } });
        const page = await a.readLog({ limit: 5 });
        expect(page.ok && page.value.rows).toEqual([]);
      } finally {
        await s.close();
        await a.close();
        await fresh.drop();
      }
    }
  });

  it("stores nothing when the command's log entry cannot be written (BR11.2)", async () => {
    await builder();
    const failing = new FailingLogStore({ connectionString: db.url, max: 1 });
    try {
      const unit = commandUnit(store, failing);
      const imported = await runLargeImport(unit, {
        bytes: sampleBytes("device-caps.json"),
        staffId: SAMPLE_STAFF_ID,
        why: "w",
        source: "SYNTHETIC - NOT REAL DATA",
      });
      expect(imported.exitCode).toBe(1);
      const loaded = await runLaunchLoad(
        store,
        { files: SAMPLE_FILES.map(sampleBytes), staffId: SAMPLE_STAFF_ID, now: NOW, source: "x" },
        unit,
      );
      expect(loaded.exitCode).toBe(1);
      expect(await store.listChanges({ limit: 5 })).toMatchObject({
        ok: true,
        value: { rows: [] },
      });
      expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
    } finally {
      await failing.close();
    }
  });
});
