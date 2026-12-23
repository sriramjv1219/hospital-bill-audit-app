// Step 10: the contracts shape suite over every rules-access operation, the default gate that
// refuses staff operations when no account can sign in, the snapshot file (W7; BR5.9), and the log scan (NFR18.4).
import type { StaffRole } from "@/contracts/types/interfaces/units";
import { fail, okVoid } from "@/contracts/server/errors/result";
import { CHECK_DECLARATIONS } from "@/contracts/server/declarations/checkDeclarations";
import { createRulesAccess, type RulesAccessUnit } from "@/units/rules-access";
import type { AccessEntry, AccessGate } from "@/units/rules-access/accessGate";
import { encodeSnapshotFile } from "@/units/rules-access/library/snapshotFile";
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";
import { shapeSuite, type OperationSpec } from "../../contracts/harness/shapeSuite";
import { captureLogs } from "../../contracts/harness/logCapture";
import { BUILDER, NOW, applyEdits, labellingAdd, refAdd } from "../helpers";
import { loadSampleLibrary } from "../../../fixtures/synthetic/rules-access/sampleLibrary";

let unit: RulesAccessUnit;
beforeAll(async () => {
  unit = createRulesAccess({ store: new InMemoryRulesAccessStore(), now: () => NOW });
  await loadSampleLibrary(unit, { now: NOW });
});

const implemented = [
  "pinSnapshot",
  "snapshotAt",
  "grievanceTimelines",
  "exportSnapshotFile",
  "loadSnapshotFile",
  "listChecks",
  "listItems",
  // Bolt 12:
  "signIn",
  "signOut",
  "requireRole",
  "logAccess",
  "authorize",
  "addAccount",
  "setRoles",
  "deactivateAccount",
  "activateAccount",
  "listAccounts",
  "readAccessLog",
  // Bolt 13:
  "proposeChange",
  "approveChange",
  "withdrawChange",
  "switchCheckState",
  "setCheckLive",
  "syncDeclarations",
  "listChanges",
  "listOverdue",
  "anonymiseAccount",
  // test-set-quality Bolt 26 (CN-43, CN-44):
  "promotionBasis",
  "checkAccess",
  // internal-ui (CN-IU1):
  "resolveStaffSession",
];
/** Every operation is built: none answers NOT_IMPLEMENTED any more (plan Step 26). */
const later: string[] = [];

shapeSuite("rules-access (C13)", () =>
  [...implemented, ...later].map((name): OperationSpec => ({
    name,
    notImplemented: later.includes(name),
    call: (input) =>
      (unit as unknown as Record<string, (i: unknown) => Promise<unknown>>)[name](input),
  })),
);

/** A gate for the tests: everything allowed, and every entry recorded in order. */
function fakeGate(over: Partial<AccessGate> = {}) {
  const entries: AccessEntry[] = [];
  const order: string[] = [];
  const gate: AccessGate = {
    requireRole: async () => (order.push("role"), okVoid()),
    requireStepUp: async () => (order.push("step-up"), okVoid()),
    log: async (entry) => (order.push("log"), entries.push(entry), okVoid()),
    ...over,
  };
  return { gate, entries, order };
}
async function gatedUnit(gate?: AccessGate) {
  const store = new InMemoryRulesAccessStore();
  const u = createRulesAccess({ store, now: () => NOW, ...(gate ? { gate } : {}) });
  await loadSampleLibrary(u, { now: NOW });
  return u;
}

describe("the snapshot file for the offline runner (W7; BR5.9)", () => {
  it("is refused with no signed-in staff: the default gate (no accounts, no provider) denies every staff call", async () => {
    const u = await gatedUnit();
    // The sample builder account exists (the launch load runs as it, review R-01); anyone else is
    // unknown to the default store and refused.
    const nobody = "stf_SyntheticUnknownOne001" as typeof BUILDER;
    expect(await u.exportSnapshotFile({ staffId: nobody })).toMatchObject({
      ok: false,
      error: { code: "ROLE_DENIED" },
    });
    expect(await u.listChecks({ staffId: nobody })).toMatchObject({
      ok: false,
      error: { code: "ROLE_DENIED" },
    });
  });

  it("exports for ops only, with step-up, and writes the export entry before returning the file (BR11.2)", async () => {
    const { gate, entries, order } = fakeGate();
    const u = await gatedUnit(gate);
    const exported = await u.exportSnapshotFile({ staffId: BUILDER });
    expect(exported.ok).toBe(true);
    expect(order).toEqual(["role", "step-up", "log"]);
    expect(entries).toEqual([
      {
        staffId: BUILDER,
        action: "export",
        targetType: "rule-snapshot",
        targetId: "8.2026-12-02",
        outcome: "allowed",
      },
    ]);
  });

  it("refuses when the role, the step-up or the log entry fails, and returns no file", async () => {
    for (const over of [
      { requireRole: async () => fail("ROLE_DENIED", "no") },
      { requireStepUp: async () => fail("STEP_UP_REQUIRED", "old") },
      { log: async () => fail("STORE_UNAVAILABLE", "down") },
    ] as Partial<AccessGate>[]) {
      const u = await gatedUnit(fakeGate(over).gate);
      const result = await u.exportSnapshotFile({ staffId: BUILDER });
      expect(result.ok).toBe(false);
    }
  });

  it("asks ops for the export and ops or domain admin for the lists", async () => {
    const seen: (readonly StaffRole[])[] = [];
    const { gate } = fakeGate({ requireRole: async (_i, roles) => (seen.push(roles), okVoid()) });
    const u = await gatedUnit(gate);
    await u.exportSnapshotFile({ staffId: BUILDER });
    await u.listChecks({ staffId: BUILDER });
    expect(seen).toEqual([["ops"], ["ops", "domain-admin"]]);
  });

  it("CN-IU12: names each listed check's declared class, which sets its precision target", async () => {
    const { gate } = fakeGate();
    const u = await gatedUnit(gate);
    const listed = await u.listChecks({ staffId: BUILDER });
    if (!listed.ok) throw new Error("list");
    expect(listed.value.rows.length).toBeGreaterThan(0);
    const declared = new Map(CHECK_DECLARATIONS.map((d) => [d.checkId as string, d.checkClass]));
    for (const row of listed.value.rows) {
      const want = declared.get(String(row.itemKey));
      if (want) expect(row.checkClass).toBe(want);
      else expect(row).not.toHaveProperty("checkClass");
    }
    expect(listed.value.rows.some((r) => r.checkClass !== undefined)).toBe(true);
  });

  it("round-trips: load gives back the snapshot that was exported, byte for byte", async () => {
    const { gate } = fakeGate();
    const u = await gatedUnit(gate);
    const exported = await u.exportSnapshotFile({ staffId: BUILDER });
    if (!exported.ok) throw new Error("export");
    const loaded = await u.loadSnapshotFile(exported.value);
    const pinned = await u.pinSnapshot();
    expect(loaded.ok && pinned.ok && loaded.value).toEqual(pinned.ok && pinned.value.snapshot);
    expect(new TextDecoder().decode(exported.value)).toContain('"schemaVersion":1');
  });

  it("S18: a damaged file fails its checksum; an unknown version and an unlisted field are named", async () => {
    const { gate } = fakeGate();
    const u = await gatedUnit(gate);
    const exported = await u.exportSnapshotFile({ staffId: BUILDER });
    if (!exported.ok) throw new Error("export");
    const text = new TextDecoder().decode(exported.value);
    const enc = (t: string) => new TextEncoder().encode(t);
    const damaged = text.replace("Room charges general ward", "Room charges general wxrd");
    expect(damaged).not.toBe(text);
    expect(await u.loadSnapshotFile(enc(damaged))).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(
      await u.loadSnapshotFile(
        enc(text.replace('"schemaVersion":1,"snapshot"', '"schemaVersion":2,"snapshot"')),
      ),
    ).toMatchObject({ ok: false, error: { code: "SCHEMA_VERSION_UNKNOWN" } });
    expect(
      await u.loadSnapshotFile(enc(text.replace('{"checksum"', '{"extra":1,"checksum"'))),
    ).toMatchObject({ ok: false, error: { code: "UNLISTED_FIELD" } });
    expect(
      await u.loadSnapshotFile(
        enc(text.replace('"abbreviations"', '"unlistedPart":1,"abbreviations"')),
      ),
    ).toMatchObject({ ok: false, error: { code: "UNLISTED_FIELD" } });
    expect(await u.loadSnapshotFile(new Uint8Array())).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(await u.loadSnapshotFile(enc("{not json"))).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(await u.loadSnapshotFile("text" as unknown as Uint8Array)).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
  });

  it("holds no bill data and no staff data: no staff ID appears in the file", async () => {
    const { gate } = fakeGate();
    const u = await gatedUnit(gate);
    const exported = await u.exportSnapshotFile({ staffId: BUILDER });
    expect(exported.ok && new TextDecoder().decode(exported.value)).not.toContain(BUILDER);
  });

  it("encodes the same snapshot to the same bytes", async () => {
    const pinned = await unit.pinSnapshot();
    if (!pinned.ok) throw new Error("pin");
    expect(
      Buffer.from(encodeSnapshotFile(pinned.value.snapshot)).equals(
        Buffer.from(encodeSnapshotFile(pinned.value.snapshot)),
      ),
    ).toBe(true);
  });
});

describe("list operations (performance design 4)", () => {
  it("page through the checks in key order, 200 at most, with a cursor", async () => {
    const { gate } = fakeGate();
    const u = await gatedUnit(gate);
    const first = await u.listChecks({ staffId: BUILDER, limit: 10 });
    expect(first.ok && first.value.rows).toHaveLength(10);
    const second = await u.listChecks({
      staffId: BUILDER,
      limit: 200,
      after: first.ok ? first.value.next : undefined,
    });
    expect(second.ok && second.value.rows).toHaveLength(23);
    expect(second.ok && second.value.next).toBeUndefined();
    expect(await u.listChecks({ staffId: BUILDER, limit: 201 })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    const items = await u.listItems({ staffId: BUILDER, limit: 5 });
    expect(items.ok && items.value.rows[0]).toMatchObject({
      itemType: "reference-item",
      revision: 1,
    });
  });
});

describe("snapshotAt and grievanceTimelines inputs", () => {
  it("refuse a label that is not a label and any unknown field", async () => {
    expect(await unit.snapshotAt({ ruleLibraryVersion: "14@2026" })).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(
      await unit.snapshotAt({ ruleLibraryVersion: "8.2026-12-02", extra: 1 } as never),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(await unit.snapshotAt({ ruleLibraryVersion: "9.2026-12-02" })).toMatchObject({
      ok: false,
      error: { code: "NOT_FOUND" },
    });
    expect((await unit.snapshotAt({ ruleLibraryVersion: "8.2026-12-02" })).ok).toBe(true);
  });
});

describe("what the log carries (NFR18.4)", () => {
  it("only allow-listed fields, never a source, owner, name or value", async () => {
    const logs = captureLogs();
    try {
      const store = new InMemoryRulesAccessStore();
      const u = createRulesAccess({ store, now: () => NOW });
      await applyEdits(store, [
        labellingAdd(),
        refAdd("gst-rate", "a", { rate: 0.1 }, {}, { source: "CANARY-SOURCE-5521" }),
      ]);
      await u.pinSnapshot();
      await u.snapshotAt({ ruleLibraryVersion: "9.2026-12-02" });
      const text = logs.raw();
      expect(text).toContain("library.pin");
      expect(text).not.toContain("CANARY-SOURCE-5521");
      expect(text).not.toContain("SYNTHETIC - NOT REAL DATA");
      for (const line of logs.lines()) {
        const allowed = new Set([
          "level",
          "time",
          "event",
          "code",
          "step",
          "durationMs",
          "count",
          "ruleLibraryVersion",
          "correlationId",
          "jobId",
          "checkRunId",
          "reportId",
          "staffId",
          "testBillId",
          "changeId",
          "checkId",
          "reasonCode",
          "readerName",
          "readerVersion",
          "changeKind",
          "alert",
          "stack",
        ]);
        for (const key of Object.keys(line)) expect(allowed.has(key)).toBe(true);
      }
      // The change kind label is kept for the five fixed kinds only.
      expect(text).toContain('"changeKind":"edit"');
    } finally {
      logs.stop();
    }
  });
});
