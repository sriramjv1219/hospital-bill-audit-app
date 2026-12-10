// Parts of the store layer that need no database: the typed error mapping (plan Step 5: no raw
// database error leaves the unit), the migration file reader, and the builder's commands over the
// in-memory store. The database job runs the same commands against real PostgreSQL.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readMigrations } from "@/units/rules-access/store/migrate";
import { mapStoreError } from "@/units/rules-access/store/errors";
import { commandUnit, runLargeImport, runLaunchLoad } from "@/units/rules-access/setup/commands";
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import {
  SAMPLE_FILES,
  SAMPLE_STAFF_ID,
  sampleBytes,
} from "../../../fixtures/synthetic/rules-access/sampleLibrary";
import { BUILDER, NOW } from "../helpers";

describe("mapStoreError: one typed failure for anything a driver throws", () => {
  it.each([
    [{ code: "55P03" }, "LIBRARY_BUSY"],
    [{ code: "ECONNREFUSED" }, "STORE_UNAVAILABLE"],
    [{ code: "57014" }, "STORE_UNAVAILABLE"],
    [{ code: "08006" }, "STORE_UNAVAILABLE"],
    [{ code: "53300" }, "STORE_UNAVAILABLE"],
    [{ code: "40P01" }, "STORE_UNAVAILABLE"],
    [{ code: "25P03" }, "STORE_UNAVAILABLE"],
    [new Error("Connection terminated unexpectedly"), "STORE_UNAVAILABLE"],
    [new Error("timeout exceeded when trying to connect"), "STORE_UNAVAILABLE"],
    [{ code: "23505" }, "INTERNAL"],
    [{ code: "P0001" }, "INTERNAL"],
    [new Error("something odd"), "INTERNAL"],
    ["a string", "INTERNAL"],
    [undefined, "INTERNAL"],
  ])("maps %p to %s", (error, code) => {
    expect(mapStoreError(error).error.code).toBe(code);
  });

  it("never copies the driver's message, which could name a value", () => {
    const failure = mapStoreError(
      Object.assign(new Error('duplicate key value violates "x" (CANARY-ROW-VALUE)'), {
        code: "23505",
      }),
    );
    expect(JSON.stringify(failure)).not.toContain("CANARY-ROW-VALUE");
  });
});

describe("readMigrations", () => {
  it("reads the repository's files in order with a checksum each", () => {
    const files = readMigrations();
    expect(files.map((f) => f.id)).toEqual(files.map((_, i) => i + 1));
    expect(files.every((f) => /^[0-9a-f]{64}$/.test(f.checksum))).toBe(true);
    expect(readMigrations().map((f) => f.checksum)).toEqual(files.map((f) => f.checksum));
  });

  it("refuses a gap in the numbering and ignores files that are not migrations", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "hbc-mig-"));
    try {
      writeFileSync(path.join(dir, "0001_a.sql"), "SELECT 1;");
      writeFileSync(path.join(dir, "README.md"), "not a migration");
      expect(readMigrations(dir)).toHaveLength(1);
      writeFileSync(path.join(dir, "0003_c.sql"), "SELECT 3;");
      expect(() => readMigrations(dir)).toThrow(/in order/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** The library store and a command unit whose access store holds the builder (ops and domain admin). */
function commandSetup() {
  const store = new InMemoryRulesAccessStore();
  const access = new InMemoryAccessStore(() => NOW);
  access.seedAccount({
    staffId: BUILDER,
    displayName: "Synthetic Builder",
    roles: ["ops", "domain-admin"],
    issuer: "https://fake-provider.test",
    subject: "synthetic-store-support-builder",
    active: true,
    createdAt: NOW.toISOString(),
  });
  return { store, access, unit: commandUnit(store, access) };
}

describe("the builder's commands over the in-memory store", () => {
  it("the launch load starts an empty library once and refuses a second time", async () => {
    const { store, unit } = commandSetup();
    const input = {
      files: SAMPLE_FILES.map(sampleBytes),
      staffId: SAMPLE_STAFF_ID,
      now: NOW,
      source: "SYNTHETIC - NOT REAL DATA (sample launch load)",
    };
    expect(await runLaunchLoad(store, input, unit)).toEqual({
      exitCode: 0,
      lines: ["load: library version 8 (8 changes)"],
    });
    const again = await runLaunchLoad(store, input, unit);
    expect(again.exitCode).toBe(1);
    expect(again.lines[0]).toContain("already holds a version");
  });

  it("the launch load prints the bad items of a refused file, never a value", async () => {
    const { store, unit } = commandSetup();
    const bad = new TextEncoder().encode(
      JSON.stringify({
        schemaVersion: 1,
        defaults: { source: "SYNTHETIC - NOT REAL DATA", owner: BUILDER },
        targetType: "reference-item",
        items: [
          {
            list: "gst-rate",
            itemId: "k",
            value: { rate: 7.77 },
            effectiveFrom: "2026-01-01",
            reviewDate: "2027-01-01",
          },
        ],
      }),
    );
    const report = await runLaunchLoad(
      store,
      {
        files: [bad],
        staffId: BUILDER,
        now: NOW,
        source: "s",
      },
      unit,
    );
    expect(report.exitCode).toBe(1);
    expect(report.lines.join("\n")).toContain("item 0 (gst-rate/k) value.rate");
    expect(report.lines.join("\n")).not.toContain("7.77");
    expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
  });

  it("says so when the store is down", async () => {
    const { store, unit } = commandSetup();
    store.down = true;
    const report = await runLaunchLoad(
      store,
      { files: [], staffId: BUILDER, now: NOW, source: "s" },
      unit,
    );
    expect(report).toEqual({ exitCode: 1, lines: ["load: store unavailable (STORE_UNAVAILABLE)"] });
  });

  it("the large import proposes one change, applies nothing, and refuses a bad file", async () => {
    const { store, unit } = commandSetup();
    const ok = await runLargeImport(unit, {
      bytes: sampleBytes("grievance-timelines.json"),
      staffId: BUILDER,
      why: "synthetic",
      source: "SYNTHETIC - NOT REAL DATA",
    });
    expect(ok.exitCode).toBe(0);
    // The six ladder steps of the synthetic timelines file (change note CN-21).
    expect(ok.lines[0]).toMatch(/with 6 edits$/);
    expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
    const refused = await runLargeImport(unit, {
      bytes: new TextEncoder().encode("{}"),
      staffId: BUILDER,
      why: "w",
      source: "s",
    });
    expect(refused.exitCode).toBe(1);
    expect(refused.lines[0]).toContain("SCHEMA_VERSION_UNKNOWN");
  });
});
