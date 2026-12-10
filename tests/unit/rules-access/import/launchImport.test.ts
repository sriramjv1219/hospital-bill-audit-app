// Step 10: the import path (W6; BR6.1 to BR6.7): each missing or malformed field is refused with its
// code, a file with one bad item proposes nothing, a good file becomes one proposed change that
// changes no snapshot until approved. Synthetic data only.
import {
  MAX_COMMAND_IMPORT_BYTES,
  MAX_WEB_IMPORT_BYTES,
  readImportFile,
} from "@/units/rules-access/import/launchImport";
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";
import { BUILDER, NOW, applyEdits, freshUnit, labellingAdd } from "../helpers";
import {
  SAMPLE_FILES,
  loadSampleLibrary,
  sampleBytes,
} from "../../../fixtures/synthetic/rules-access/sampleLibrary";

const enc = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const item = (over: Record<string, unknown> = {}) => ({
  list: "gst-rate",
  itemId: "medicines",
  value: { rate: 0.12 },
  effectiveFrom: "2026-01-01",
  reviewDate: "2027-01-01",
  ...over,
});
const file = (items: unknown[], over: Record<string, unknown> = {}) =>
  enc({
    schemaVersion: 1,
    defaults: { source: "SYNTHETIC - NOT REAL DATA", owner: BUILDER },
    targetType: "reference-item",
    items,
    ...over,
  });

async function read(bytes: Uint8Array, channel: "web" | "command" = "web") {
  return readImportFile(new InMemoryRulesAccessStore(), bytes, { channel });
}
const problemsOf = (
  r: unknown,
): { position: number; key: string; field: string; reason: string }[] =>
  typeof r === "object" && r !== null && "problems" in r
    ? (r as { problems: { position: number; key: string; field: string; reason: string }[] })
        .problems
    : [];

describe("the sample launch files (Q5 A)", () => {
  it("each carries the source text SYNTHETIC - NOT REAL DATA and imports cleanly", async () => {
    for (const name of SAMPLE_FILES) {
      const bytes = sampleBytes(name);
      const parsed = JSON.parse(new TextDecoder().decode(bytes)) as {
        defaults: { source: string };
      };
      expect(parsed.defaults.source).toContain("SYNTHETIC - NOT REAL DATA");
      const plan = await read(bytes);
      expect(plan.ok).toBe(true);
    }
  });

  it("are small enough to go through the screen", () => {
    for (const name of SAMPLE_FILES)
      expect(sampleBytes(name).byteLength).toBeLessThan(MAX_WEB_IMPORT_BYTES);
  });
});

describe("a good file (W6 steps 3 to 5)", () => {
  it("becomes one change set of adds; defaults fill source and owner but never a date (BR6.3)", async () => {
    const plan = await read(file([item(), item({ itemId: "devices" })]));
    expect(plan).toMatchObject({ ok: true, value: { targetType: "reference-item" } });
    if (!plan.ok) return;
    expect(plan.value.edits).toHaveLength(2);
    expect(plan.value.edits[0]).toMatchObject({
      operation: "add",
      targetKey: "gst-rate/medicines",
      after: { source: "SYNTHETIC - NOT REAL DATA", owner: BUILDER, effectiveFrom: "2026-01-01" },
    });
  });

  it("an item's own source and owner win over the defaults", async () => {
    const plan = await read(
      file([item({ source: "own source", owner: "stf_AnotherOwnerSynthetic1" })]),
    );
    expect(plan.ok && plan.value.edits[0].after).toMatchObject({
      source: "own source",
      owner: "stf_AnotherOwnerSynthetic1",
    });
  });

  it("an item of a list that already holds the key becomes a replace against its highest revision (BR1.9)", async () => {
    const store = new InMemoryRulesAccessStore();
    await applyEdits(store, [
      {
        targetType: "reference-item",
        targetKey: "gst-rate/medicines",
        operation: "add",
        after: {
          value: { rate: 0.05 },
          source: "s",
          effectiveFrom: "2026-01-01",
          owner: BUILDER,
          reviewDate: "2027-01-01",
        },
      },
    ]);
    const plan = await readImportFile(store, file([item()]), { channel: "web" });
    expect(plan.ok && plan.value.edits[0]).toMatchObject({
      operation: "replace",
      beforeRevision: 1,
    });
  });

  it("is proposed, not applied: no snapshot differs and the change stays proposed (BR2.1, BR6.1)", async () => {
    const { store, unit } = freshUnit();
    await applyEdits(store, [labellingAdd()]);
    const before = await unit.snapshotAt({ ruleLibraryVersion: "1.2026-12-02" });
    const proposed = await unit.importFile(
      file([item()]),
      { channel: "web" },
      { staffId: BUILDER, why: "synthetic", source: "SYNTHETIC - NOT REAL DATA" },
    );
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;
    const change = await store.getChange(proposed.value.changeId);
    expect(change.ok && change.value).toMatchObject({
      status: "proposed",
      kind: "import",
      proposedBy: BUILDER,
    });
    const latest = await store.latestVersion();
    expect(latest.ok && latest.value?.number).toBe(1);
    expect(JSON.stringify(await unit.snapshotAt({ ruleLibraryVersion: "1.2026-12-02" }))).toBe(
      JSON.stringify(before),
    );
  });

  it("keeps no copy of the file, only the change set it became (BR6.7)", async () => {
    const { store, unit } = freshUnit();
    const marker = "CANARY-FILE-NOTE-7731";
    const bytes = file([item()], { note: undefined });
    const proposed = await unit.importFile(
      bytes,
      { channel: "web" },
      { staffId: BUILDER, why: "synthetic", source: marker },
    );
    expect(proposed.ok).toBe(true);
    // Only the change's own fields reach the store; the file's own text is nowhere in it.
    expect(
      JSON.stringify(proposed.ok && (await store.getChange(proposed.value.changeId))),
    ).not.toContain("schemaVersion");
  });

  it("refuses a proposal without a reason or a source (BR2.2)", async () => {
    const { unit } = freshUnit();
    const noWhy = await unit.importFile(
      file([item()]),
      { channel: "web" },
      { staffId: BUILDER, why: "", source: "x" },
    );
    expect(noWhy).toMatchObject({ ok: false, error: { code: "MISSING_PROVENANCE" } });
  });
});

describe("a bad file is refused whole, with the bad items listed (BR6.2, BR6.4, BR6.5)", () => {
  it("S2: one item of 1,000 without a source and no default names that item and proposes nothing", async () => {
    const items = Array.from({ length: 1000 }, (_, i) =>
      item({ itemId: `k${i}`, source: "SYNTHETIC - NOT REAL DATA" }),
    );
    delete (items[417] as Record<string, unknown>).source;
    const bytes = enc({
      schemaVersion: 1,
      defaults: { owner: BUILDER },
      targetType: "reference-item",
      items,
    });
    const { store, unit } = freshUnit();
    const proposed = await unit.importFile(
      bytes,
      { channel: "web" },
      { staffId: BUILDER, why: "w", source: "s" },
    );
    expect(proposed).toMatchObject({ ok: false, error: { code: "MISSING_PROVENANCE" } });
    expect(problemsOf(proposed)).toEqual([
      { position: 417, key: "gst-rate/k417", field: "source", reason: "missing" },
    ]);
    expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
    expect(store.dump()).toEqual([]);
  });

  it("a missing owner with no default is MISSING_PROVENANCE too", async () => {
    const bytes = enc({
      schemaVersion: 1,
      defaults: { source: "SYNTHETIC - NOT REAL DATA" },
      targetType: "reference-item",
      items: [item({ itemId: "needs-owner" })],
    });
    const result = await read(bytes);
    expect(result).toMatchObject({ ok: false, error: { code: "MISSING_PROVENANCE" } });
    expect(problemsOf(result)[0]).toMatchObject({
      position: 0,
      key: "gst-rate/needs-owner",
      field: "owner",
      reason: "missing",
    });
  });

  it.each(["effectiveFrom", "reviewDate"])(
    "a missing %s is never defaulted: MISSING_PROVENANCE",
    async (field) => {
      const bad = item() as Record<string, unknown>;
      delete bad[field];
      const result = await read(file([bad]));
      expect(result).toMatchObject({ ok: false, error: { code: "MISSING_PROVENANCE" } });
      expect(problemsOf(result)[0].field).toBe(field);
    },
  );

  it("an unknown schemaVersion is SCHEMA_VERSION_UNKNOWN, read before anything else", async () => {
    expect(await read(enc({ schemaVersion: 2, junk: true }))).toMatchObject({
      ok: false,
      error: { code: "SCHEMA_VERSION_UNKNOWN" },
    });
    expect(await read(enc({ items: [] }))).toMatchObject({
      ok: false,
      error: { code: "SCHEMA_VERSION_UNKNOWN" },
    });
    expect(await read(enc([1, 2]))).toMatchObject({
      ok: false,
      error: { code: "SCHEMA_VERSION_UNKNOWN" },
    });
  });

  it("a field the schema does not list is UNLISTED_FIELD: at the top, in an item, and in a value", async () => {
    expect(await read(file([item()], { extra: 1 }))).toMatchObject({
      ok: false,
      error: { code: "UNLISTED_FIELD" },
    });
    expect(await read(file([item({ extra: 1 })]))).toMatchObject({
      ok: false,
      error: { code: "UNLISTED_FIELD" },
    });
    expect(await read(file([item({ value: { rate: 0.1, extra: 1 } })]))).toMatchObject({
      ok: false,
      error: { code: "UNLISTED_FIELD" },
    });
    expect(await read(file([item()], { defaults: { source: "s", extra: 1 } }))).toMatchObject({
      ok: false,
      error: { code: "UNLISTED_FIELD" },
    });
  });

  it("a malformed value is VALIDATION_FAILED, naming its field and never its value", async () => {
    const result = await read(
      file([item({ list: "nppa-ceiling", value: { ceilingPaisePerUnit: 1.5 }, unit: "tablet" })]),
    );
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(JSON.stringify(result)).not.toContain("1.5");
    expect(problemsOf(result)[0].field).toBe("value.ceilingPaisePerUnit");
  });

  it("an empty file, an empty list, more than 50,000 items and a target type mismatch are refused", async () => {
    expect(await read(new Uint8Array())).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(await read(new TextEncoder().encode("not json"))).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(await read(file([]))).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(await read(file(Array(50_001).fill(item())))).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    expect(await read(file([item()], { targetType: "check" }))).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    // A catalogue file whose items are reference items does not parse as catalogue entries.
    expect(await read(file([item()], { targetType: "catalogue-entry" }))).toMatchObject({
      ok: false,
    });
  });

  it("a repeated target in one file is refused", async () => {
    const result = await read(file([item(), item()]));
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(problemsOf(result)[0]).toMatchObject({
      position: 1,
      field: "key",
      reason: "repeated in the file",
    });
  });

  it("lists at most 100 bad items", async () => {
    const result = await read(
      file(Array.from({ length: 300 }, (_, i) => item({ itemId: `k${i}`, value: { rate: 7 } }))),
    );
    expect(problemsOf(result)).toHaveLength(100);
  });

  it("refuses an owner that is not an active staff account when the check is wired (BR1.2)", async () => {
    const result = await readImportFile(new InMemoryRulesAccessStore(), file([item()]), {
      channel: "web",
      isActiveOwner: () => false,
    });
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(problemsOf(result)[0].field).toBe("owner");
  });

  it("limits a file to 4,000,000 bytes on the screen and 100,000,000 through the builder's command", async () => {
    const big = new Uint8Array(MAX_WEB_IMPORT_BYTES + 1);
    expect(await read(big, "web")).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    // Over the web limit but under the command limit is read (and fails only on its content).
    const result = await read(big, "command");
    expect(result).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED", reason: expect.stringContaining("not readable") },
    });
    expect(MAX_COMMAND_IMPORT_BYTES).toBe(100_000_000);
  });

  it("refuses a catalogue entry outside the shared vocabulary and keeps the rest of the file unapplied", async () => {
    const entry = {
      catalogueEntryId: "e1",
      kind: "drug",
      standardName: "Synthetic",
      category: "Not a category",
      synonyms: [],
      hospitalCodes: [],
      effectiveFrom: "2026-01-01",
      reviewDate: "2027-01-01",
    };
    const result = await read(file([entry], { targetType: "catalogue-entry" }));
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
  });
});

describe("the builder's launch load (BR6.6)", () => {
  it("loads the sample files, the labelling settings and a shadow row for every declared check", async () => {
    const { store, unit } = freshUnit();
    const loaded = await loadSampleLibrary(unit, { now: NOW });
    expect(loaded).toMatchObject({ ok: true });
    const latest = await store.latestVersion();
    expect(latest.ok && latest.value?.number).toBe(SAMPLE_FILES.length + 2);
    const pinned = await unit.pinSnapshot();
    expect(pinned.ok && pinned.value.snapshot.checks.every((c) => c.state === "shadow")).toBe(true);
    expect(pinned.ok && pinned.value.snapshot.labellingSettings.complexCategories).toEqual([
      "ICU/HDU",
      "OT & Procedure",
      "Anaesthesia",
      "Implants & Devices",
      "Blood & Blood Products",
    ]);
  });

  it("stops at the first refusal and applies nothing after it", async () => {
    const { store, unit } = freshUnit();
    const loaded = await unit.loadLaunchData({
      files: [
        sampleBytes("device-caps.json"),
        enc({ schemaVersion: 9 }),
        sampleBytes("catalogue.json"),
      ],
      staffId: BUILDER,
      now: NOW,
      source: "SYNTHETIC - NOT REAL DATA",
    });
    expect(loaded).toMatchObject({ ok: false, error: { code: "SCHEMA_VERSION_UNKNOWN" } });
    const latest = await store.latestVersion();
    expect(latest.ok && latest.value?.number).toBe(1);
  });

  it("refuses a launch library missing any of the six ladder steps, applying nothing (R-26)", async () => {
    const { store, unit } = freshUnit();
    const timelines = JSON.parse(new TextDecoder().decode(sampleBytes("grievance-timelines.json")));
    const withoutNppa = enc({
      ...timelines,
      items: timelines.items.filter((i: { value: { step: string } }) => i.value.step !== "nppa"),
    });
    const loaded = await unit.loadLaunchData({
      files: SAMPLE_FILES.map((f) =>
        f === "grievance-timelines.json" ? withoutNppa : sampleBytes(f),
      ),
      staffId: BUILDER,
      now: NOW,
      source: "SYNTHETIC - NOT REAL DATA",
    });
    expect(loaded).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED", reason: expect.stringContaining("nppa") },
    });
    expect(await store.latestVersion()).toEqual({ ok: true, value: undefined });
  });
});
