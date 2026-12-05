// Review R-01 (Bolt 13 repair): the large import and the launch load follow the command-channel rule
// of large-approval, pause and declaration-sync. The named account must be active and hold the role,
// its access-log entry (channel `command`) is written before the change is stored, and a log-write
// failure stores nothing (BR10.3, BR11.1, BR11.2). The sample loader stays unchecked and refuses the
// launch profile. In-memory stores; synthetic data only.
import type { StaffId } from "@/contracts/types/ids";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import {
  commandUnit,
  runLargeImport,
  runLaunchLoad,
  runSampleLoad,
  sampleLoadRefusal,
} from "@/units/rules-access/setup/commands";
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";
import {
  SAMPLE_FILES,
  SAMPLE_STAFF_ID,
  sampleBytes,
} from "../../../fixtures/synthetic/rules-access/sampleLibrary";
import { NOW } from "../helpers";

function setup(roles: StaffRole[] = ["ops", "domain-admin"], active = true) {
  const store = new InMemoryRulesAccessStore();
  const access = new InMemoryAccessStore(() => NOW);
  access.seedAccount({
    staffId: SAMPLE_STAFF_ID,
    displayName: "Synthetic Builder",
    roles,
    issuer: "https://fake-provider.test",
    subject: "synthetic-import-builder",
    active,
    createdAt: NOW.toISOString(),
    ...(active ? {} : { deactivatedAt: NOW.toISOString() }),
  });
  return { store, access, unit: commandUnit(store, access) };
}

const importInput = (staffId: StaffId = SAMPLE_STAFF_ID) => ({
  bytes: sampleBytes("grievance-timelines.json"),
  staffId,
  why: "synthetic large import",
  source: "SYNTHETIC - NOT REAL DATA",
});

const loadInput = (staffId: StaffId = SAMPLE_STAFF_ID) => ({
  files: SAMPLE_FILES.map(sampleBytes),
  staffId,
  now: NOW,
  source: "SYNTHETIC - NOT REAL DATA (sample launch load)",
});

describe("the large import as a named account (R-01)", () => {
  it("logs the change on the command channel before storing it, as an active domain admin", async () => {
    const { store, access, unit } = setup(["domain-admin"]);
    const report = await runLargeImport(unit, importInput());
    expect(report.exitCode).toBe(0);
    const changeId = report.lines[0].match(/chg_[A-Za-z0-9_-]{22}/)?.[0];
    const [entry] = access.dumpLog();
    expect(entry).toMatchObject({
      staffId: SAMPLE_STAFF_ID,
      action: "write",
      targetType: "other",
      targetId: changeId,
      outcome: "allowed",
      channel: "command",
    });
    const stored = await store.getChange(changeId as never);
    expect(stored.ok && stored.value).toMatchObject({
      status: "proposed",
      proposedBy: SAMPLE_STAFF_ID,
    });
  });

  it("refuses an inactive account, an account without the domain-admin role, and an unknown one", async () => {
    for (const [roles, active] of [
      [["ops", "domain-admin"], false],
      [["ops"], true],
      [["support"], true],
    ] as const) {
      const { store, access, unit } = setup([...roles], active);
      const report = await runLargeImport(unit, importInput());
      expect(report).toMatchObject({
        exitCode: 1,
        lines: [expect.stringContaining("ROLE_DENIED")],
      });
      expect(access.dumpLog()).toEqual([]);
      expect(await store.listChanges({ limit: 5 })).toMatchObject({
        ok: true,
        value: { rows: [] },
      });
    }
    const { unit } = setup();
    const unknown = await runLargeImport(
      unit,
      importInput("stf_SyntheticUnknownOne001" as StaffId),
    );
    expect(unknown.lines[0]).toContain("ROLE_DENIED");
  });

  it("stores nothing when the log entry cannot be written (BR11.2)", async () => {
    const { store, access, unit } = setup();
    access.failBetweenLogAndOutbox = true;
    const report = await runLargeImport(unit, importInput());
    expect(report.exitCode).toBe(1);
    expect(access.dumpLog()).toEqual([]);
    expect(await store.listChanges({ limit: 5 })).toMatchObject({ ok: true, value: { rows: [] } });
  });

  it("checks the account on the facade's web channel too", async () => {
    const { unit } = setup(["ops"]);
    const proposed = await unit.importFile(
      sampleBytes("grievance-timelines.json"),
      { channel: "web" },
      { staffId: SAMPLE_STAFF_ID, why: "w", source: "SYNTHETIC - NOT REAL DATA" },
    );
    expect(proposed).toMatchObject({ ok: false, error: { code: "ROLE_DENIED" } });
  });
});

describe("the launch load as a named account (R-01)", () => {
  it("writes one command entry per change, each before its change, and loads the library", async () => {
    const { store, access, unit } = setup();
    const report = await runLaunchLoad(store, loadInput(), unit);
    expect(report).toEqual({ exitCode: 0, lines: ["load: library version 8 (8 changes)"] });
    const entries = access.dumpLog();
    expect(entries).toHaveLength(8);
    expect(entries.every((e) => e.action === "write" && e.channel === "command")).toBe(true);
    const page = await store.listChanges({ limit: 20 });
    const ids = page.ok ? page.value.rows.map((r) => r.change.changeId).sort() : [];
    expect(entries.map((e) => e.targetId).sort()).toEqual(ids);
  });

  it("needs an active account with both ops and domain admin", async () => {
    for (const [roles, active] of [
      [["ops", "domain-admin"], false],
      [["ops"], true],
      [["domain-admin"], true],
    ] as const) {
      const { store, access, unit } = setup([...roles], active);
      const report = await runLaunchLoad(store, loadInput(), unit);
      expect(report).toMatchObject({
        exitCode: 1,
        lines: [expect.stringContaining("ROLE_DENIED")],
      });
      expect(access.dumpLog()).toEqual([]);
      expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
    }
  });

  it("stops before the first change when its log entry cannot be written (BR11.2)", async () => {
    const { store, access, unit } = setup();
    access.failBetweenLogAndOutbox = true;
    const report = await runLaunchLoad(store, loadInput(), unit);
    expect(report.exitCode).toBe(1);
    expect(access.dumpLog()).toEqual([]);
    expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
    expect(await store.listChanges({ limit: 5 })).toMatchObject({ ok: true, value: { rows: [] } });
  });

  it("refuses a web caller and a named account other than the input's", async () => {
    const { unit } = setup();
    expect(
      await unit.changes.launchLoad({ channel: "web", staffId: SAMPLE_STAFF_ID }, loadInput()),
    ).toMatchObject({ ok: false, error: { code: "ROLE_DENIED" } });
    expect(
      await unit.changes.launchLoad(
        { channel: "command", staffId: "stf_SyntheticUnknownOne001" as StaffId },
        loadInput(),
      ),
    ).toMatchObject({ ok: false, error: { code: "ROLE_DENIED" } });
  });
});

describe("the sample loader: throwaway databases only", () => {
  it("loads with no account and no log entry", async () => {
    const store = new InMemoryRulesAccessStore();
    expect(await runSampleLoad(store, loadInput())).toEqual({
      exitCode: 0,
      lines: ["load: library version 8 (8 changes)"],
    });
    expect((await runSampleLoad(store, loadInput())).exitCode).toBe(1);
  });

  it("refuses the launch profile and an unreadable profile, and allows the others", () => {
    expect(sampleLoadRefusal({ APP_BUILD_PROFILE: "launch" })?.exitCode).toBe(1);
    expect(sampleLoadRefusal({ NODE_ENV: "production" })?.exitCode).toBe(1);
    expect(sampleLoadRefusal({ APP_BUILD_PROFILE: "nonsense" })?.exitCode).toBe(1);
    for (const profile of ["skeleton", "test", "reader-test"]) {
      expect(sampleLoadRefusal({ APP_BUILD_PROFILE: profile })).toBeUndefined();
    }
  });
});
