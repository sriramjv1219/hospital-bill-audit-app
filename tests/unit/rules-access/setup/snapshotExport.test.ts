// The builder-machine snapshot export (accuracy-runner Q10 A; review R-01; contract-summary CN-18):
// a set-up command beside the large import and pause, NOT a C13 operation. It is on neither the
// `RulesAccess` interface nor the facade. It refuses the launch profile, needs an active ops
// account, writes its access-log entry (channel `command`) before the file is made, and gives the
// web export's bytes for the same library version. The web export still needs ops and a fresh second
// factor. In-memory stores; synthetic data only.
import type { StaffId } from "@/contracts/types/ids";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { fail, okVoid } from "@/contracts/server/errors/result";
import { newSecretToken } from "@/contracts/server/ids/newId";
import { createRulesAccess } from "@/units/rules-access";
import type { AccessGate } from "@/units/rules-access/accessGate";
import { InternalAccess } from "@/units/rules-access/auth/internalAccess";
import { decodeSnapshotFile } from "@/units/rules-access/library/snapshotFile";
import type { AccessLogEntry } from "@/units/rules-access/model/access";
import {
  commandUnit,
  runSnapshotExport,
  snapshotExportRefusal,
} from "@/units/rules-access/setup/commands";
import type { RulesAccess } from "@/contracts/types/interfaces/units";
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";
import {
  SAMPLE_STAFF_ID,
  loadSampleLibrary,
} from "../../../fixtures/synthetic/rules-access/sampleLibrary";
import { NOW } from "../helpers";

const EXPORTER = "stf_SyntheticSnapshotOps01" as StaffId;

async function setup(roles: StaffRole[] = ["ops"], active = true) {
  const store = new InMemoryRulesAccessStore();
  const access = new InMemoryAccessStore(() => NOW);
  const loader = commandUnit(store, access);
  const loaded = await loadSampleLibrary(loader, { now: NOW });
  if (!loaded.ok) throw new Error("sample load failed");
  access.seedAccount({
    staffId: EXPORTER,
    displayName: "Synthetic Snapshot Exporter",
    roles,
    issuer: "https://fake-provider.test",
    subject: "synthetic-snapshot-exporter",
    active,
    createdAt: NOW.toISOString(),
    ...(active ? {} : { deactivatedAt: NOW.toISOString() }),
  });
  const before = access.dumpLog().length;
  return { store, access, unit: commandUnit(store, access), before };
}

const exportEntries = (log: readonly AccessLogEntry[]) => log.filter((e) => e.action === "export");

describe("the builder-machine snapshot export (CN-18, review R-01)", () => {
  it("is not a C13 operation: not on the RulesAccess interface and not on the facade", async () => {
    type NotOnInterface = "exportSnapshotFileByCommand" extends keyof RulesAccess ? false : true;
    const notOnInterface: NotOnInterface = true;
    expect(notOnInterface).toBe(true);
    const { unit } = await setup();
    expect("exportSnapshotFileByCommand" in unit).toBe(false);
    expect(Object.getOwnPropertyNames(Object.getPrototypeOf(unit))).not.toContain(
      "exportSnapshotFileByCommand",
    );
  });

  it("exports as an active ops account and logs it first on the command channel", async () => {
    const { store, access } = await setup();
    const report = await runSnapshotExport(store, access, { staffId: EXPORTER });
    expect(report.exitCode).toBe(0);
    expect(report.lines).toEqual([`snapshot-export: ${report.bytes!.length} bytes`]);
    const decoded = decodeSnapshotFile(report.bytes!);
    if (!decoded.ok) throw new Error(decoded.error.code);
    expect(exportEntries(access.dumpLog())).toEqual([
      expect.objectContaining({
        staffId: EXPORTER,
        action: "export",
        targetType: "rule-snapshot",
        targetId: decoded.value.ruleLibraryVersion,
        outcome: "allowed",
        channel: "command",
      }),
    ]);
  });

  it("refuses without the ops role, an inactive account and an unknown one, logging no export", async () => {
    for (const [roles, active] of [
      [["domain-admin"], true],
      [["support"], true],
      [["ops"], false],
    ] as const) {
      const { store, access } = await setup([...roles], active);
      const report = await runSnapshotExport(store, access, { staffId: EXPORTER });
      expect(report).toMatchObject({
        exitCode: 1,
        lines: [expect.stringContaining("ROLE_DENIED")],
      });
      expect(report.bytes).toBeUndefined();
      expect(exportEntries(access.dumpLog())).toEqual([]);
    }
    const { store, access } = await setup();
    const unknown = await runSnapshotExport(store, access, {
      staffId: "stf_SyntheticNobodyHere001" as StaffId,
    });
    expect(unknown.lines[0]).toContain("ROLE_DENIED");
    expect(exportEntries(access.dumpLog())).toEqual([]);
  });

  it("refuses an unlisted field", async () => {
    const { store, access } = await setup();
    const result = await runSnapshotExport(store, access, {
      staffId: EXPORTER,
      staffSessionId: "x",
    } as never);
    expect(result).toMatchObject({
      exitCode: 1,
      lines: [expect.stringContaining("VALIDATION_FAILED")],
    });
  });

  it("refuses the launch profile and an unreadable profile before reading anything", async () => {
    const { store, access } = await setup();
    for (const env of [
      { APP_BUILD_PROFILE: "launch" },
      { NODE_ENV: "production" },
      { APP_BUILD_PROFILE: "nonsense" },
    ]) {
      const report = await runSnapshotExport(store, access, { staffId: EXPORTER }, env);
      expect(report).toMatchObject({
        exitCode: 1,
        lines: [expect.stringContaining("launch profile")],
      });
      expect(report.bytes).toBeUndefined();
    }
    expect(exportEntries(access.dumpLog())).toEqual([]);
    for (const profile of ["skeleton", "test", "reader-test"]) {
      expect(snapshotExportRefusal({ APP_BUILD_PROFILE: profile })).toBeUndefined();
    }
    expect(snapshotExportRefusal({})).toBeUndefined();
  });

  it("exports nothing when the access-log entry cannot be written (BR11.2)", async () => {
    const { store, access } = await setup();
    access.appendLog = async () => fail("STORE_UNAVAILABLE", "synthetic log failure");
    const result = await runSnapshotExport(store, access, { staffId: EXPORTER });
    expect(result).toMatchObject({
      exitCode: 1,
      lines: [expect.stringContaining("STORE_UNAVAILABLE")],
    });
    expect(result.bytes).toBeUndefined();
  });

  it("gives the same bytes as the web export for the same library version", async () => {
    const { store, access } = await setup();
    const command = await runSnapshotExport(store, access, { staffId: EXPORTER });
    const allowAll: AccessGate = {
      requireRole: async () => okVoid(),
      requireStepUp: async () => okVoid(),
      log: async () => okVoid(),
    };
    const web = createRulesAccess({
      store,
      gate: allowAll,
      access: new InternalAccess({
        store: access,
        settings: {
          cookieKey: Buffer.from(newSecretToken(), "base64url"),
          signedOutPath: "/internal",
        },
      }),
    });
    const webExport = await web.exportSnapshotFile({ staffId: EXPORTER });
    if (!command.bytes || !webExport.ok) throw new Error("export failed");
    expect(Buffer.from(command.bytes).equals(Buffer.from(webExport.value))).toBe(true);
  });

  it("leaves the web export needing a fresh second factor", async () => {
    const { store, access } = await setup();
    const web = commandUnit(store, access);
    expect(await web.exportSnapshotFile({ staffId: EXPORTER })).toMatchObject({
      ok: false,
      error: { code: "STEP_UP_REQUIRED" },
    });
    expect(SAMPLE_STAFF_ID).not.toBe(EXPORTER);
  });
});
