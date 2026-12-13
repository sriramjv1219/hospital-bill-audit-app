// The record-store conformance suite (plan Step 8): the same behaviour from the in-memory store
// (Jest) and from the PostgreSQL functions (tests/db/feedback-insights/store.test.ts). Synthetic
// records only.
import type { RecordStore, GroupedCountRow } from "@/units/feedback-insights/store/recordStore";
import { CLOCK_OUT_OF_BOUNDS } from "@/units/feedback-insights/store/recordStore";
import { syntheticGroups, syntheticRecord } from "./syntheticRecords";

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

/** What the suite needs from a store under test. */
export interface ConformanceTarget {
  readonly store: RecordStore;
  /** The application clock the store is checked against. */
  now(): number;
  /** Moves the application clock and the store's own clock forward together. */
  advance(ms: number): Promise<void>;
  /** Removes every record, run and total, and puts both clocks back. */
  reset(): Promise<void>;
}

function value<T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T {
  if (!result.ok) throw new Error(`expected success, got ${JSON.stringify(result.error)}`);
  return result.value;
}

function groupsOf(rows: GroupedCountRow[]) {
  return rows.filter(
    (r): r is Extract<GroupedCountRow, { rowKind: "group" }> => r.rowKind === "group",
  );
}

/** Registers the conformance tests against `target`. */
export function recordStoreConformance(name: string, target: () => ConformanceTarget): void {
  describe(`record store conformance: ${name}`, () => {
    let t: ConformanceTarget;
    beforeEach(async () => {
      t = target();
      await t.reset();
    });

    async function storeMany(count: number, input: Parameters<typeof syntheticRecord>[0]) {
      for (let i = 0; i < count; i += 1) {
        const record = syntheticRecord({ ...input, now: t.now() });
        value(await t.store.storeRecord(record, syntheticGroups(record)));
      }
    }

    it("inserts only if absent: a repeat answers inserted false and leaves one record", async () => {
      const record = syntheticRecord({ now: t.now() });
      expect(value(await t.store.storeRecord(record, syntheticGroups(record)))).toEqual({
        inserted: true,
      });
      expect(value(await t.store.storeRecord(record, syntheticGroups(record)))).toEqual({
        inserted: false,
      });
      expect(value(await t.store.storeSize()).recordCount).toBe(1);
    });

    it("refuses a double-flagged record whole (R-14)", async () => {
      const record = syntheticRecord({ now: t.now(), findings: [{}, {}] });
      const groups = syntheticGroups(record).map((g) => ({ ...g, recordFirst: true }));
      const result = await t.store.storeRecord(record, groups);
      expect(result.ok).toBe(false);
      expect(value(await t.store.storeSize()).recordCount).toBe(0);
    });

    it("refuses group rows with another record's ID or delete-by time", async () => {
      const record = syntheticRecord({ now: t.now() });
      const [row] = syntheticGroups(record);
      expect((await t.store.storeRecord(record, [{ ...row, recordId: "Z".repeat(22) }])).ok).toBe(
        false,
      );
      expect(
        (await t.store.storeRecord(record, [{ ...row, deleteBy: new Date(0).toISOString() }])).ok,
      ).toBe(false);
      expect(value(await t.store.storeSize()).recordCount).toBe(0);
    });

    it("refuses a now more than 5 minutes from the store's clock with clock-out-of-bounds", async () => {
      const off = t.now() + 5 * MINUTE + 1000;
      for (const result of [
        await t.store.groupedCounts(off),
        await t.store.deleteDueRecords(off, 10),
        await t.store.countDueRecords(off, 0),
        await t.store.deleteOldRuns(off),
        await t.store.groupedCounts(t.now() - 5 * MINUTE - 1000),
      ]) {
        expect(result).toEqual({
          ok: false,
          error: expect.objectContaining({ reason: CLOCK_OUT_OF_BOUNDS }),
        });
      }
    });

    it("refuses a delete-by outside its bounds and stores nothing", async () => {
      const early = syntheticRecord({ now: t.now(), storedAt: t.now() - 2 * DAY });
      const result = await t.store.storeRecord(early, syntheticGroups(early));
      expect(result).toEqual({
        ok: false,
        error: expect.objectContaining({ reason: CLOCK_OUT_OF_BOUNDS }),
      });
      expect(value(await t.store.storeSize()).recordCount).toBe(0);
    });

    it("never counts an expired record and deletes only due ones (BR6.3)", async () => {
      await storeMany(5, { now: 0, hospital: "Synthetic Hospital A", city: "Testpur" });
      await t.advance(DAY);
      await storeMany(1, { now: 0, hospital: "Synthetic Hospital A", city: "Testpur" });
      await t.advance(89 * DAY);
      const rows = value(await t.store.groupedCounts(t.now()));
      expect(rows.find((r) => r.rowKind === "total")).toEqual({ rowKind: "total", records: null });
      expect(groupsOf(rows)).toEqual([]);
      expect(value(await t.store.countDueRecords(t.now(), 0))).toBe(5);
      expect(value(await t.store.deleteDueRecords(t.now(), 500))).toBe(5);
      expect(value(await t.store.storeSize()).recordCount).toBe(1);
      expect(value(await t.store.deleteDueRecords(t.now(), 500))).toBe(0);
    });

    it("deletes in batches of at most 500", async () => {
      await storeMany(501, { now: 0 });
      await t.advance(90 * DAY);
      expect(value(await t.store.deleteDueRecords(t.now(), 500))).toBe(500);
      expect(value(await t.store.deleteDueRecords(t.now(), 500))).toBe(1);
      expect((await t.store.deleteDueRecords(t.now(), 501)).ok).toBe(false);
    });

    it("shows a group of 5 records and folds a group of 3 into Other, hiding Other and the total (S12)", async () => {
      await storeMany(5, {
        now: 0,
        hospital: "Synthetic Hospital A",
        city: "Testpur",
        findings: [{ rating: "wrong", reason: "amount-wrong" }],
      });
      await storeMany(3, { now: 0, hospital: "Synthetic Hospital B", city: "Testpur" });
      const rows = value(await t.store.groupedCounts(t.now()));
      expect(groupsOf(rows)).toEqual([
        {
          rowKind: "group",
          hospitalKey: "synthetic hospital a",
          cityKey: "testpur",
          procedure: "(not recorded)",
          checkId: "chk_dup-01",
          records: 5,
          findings: 5,
          ratings: { helpful: 0, notHelpful: 0, wrong: 5, unrated: 0 },
          reasons: { "amount-wrong": 5 },
        },
      ]);
      expect(rows.find((r) => r.rowKind === "other")).toEqual({
        rowKind: "other",
        records: null,
        findings: null,
        ratings: null,
        reasons: null,
      });
      expect(rows.find((r) => r.rowKind === "total")).toEqual({ rowKind: "total", records: null });
    });

    it("shows Other's counts and the total once Other holds 5 records", async () => {
      for (const hospital of ["H1", "H2", "H3", "H4", "H5"]) {
        await storeMany(1, { now: 0, hospital: `Synthetic ${hospital}`, city: "Testpur" });
      }
      const rows = value(await t.store.groupedCounts(t.now()));
      expect(groupsOf(rows)).toEqual([]);
      expect(rows.find((r) => r.rowKind === "other")).toEqual({
        rowKind: "other",
        records: 5,
        findings: 5,
        ratings: { helpful: 0, notHelpful: 0, wrong: 0, unrated: 5 },
        reasons: {},
      });
      expect(rows.find((r) => r.rowKind === "total")).toEqual({ rowKind: "total", records: 5 });
    });

    it("counts a finding with two check IDs and a record with two procedures under each (BR7.2)", async () => {
      await storeMany(5, {
        now: 0,
        hospital: "Synthetic Hospital A",
        city: "Testpur",
        procedures: ["Appendectomy", "Cholecystectomy"],
        findings: [{ checkIds: ["chk_dup-01", "chk_rx-02"] }, { checkIds: ["chk_dup-01"] }],
      });
      const groups = groupsOf(value(await t.store.groupedCounts(t.now())));
      expect(groups).toHaveLength(4);
      const dup = groups.filter((g) => g.checkId === "chk_dup-01");
      expect(dup.map((g) => [g.procedure, g.records, g.findings])).toEqual([
        ["Appendectomy", 5, 10],
        ["Cholecystectomy", 5, 10],
      ]);
      const rx = groups.filter((g) => g.checkId === "chk_rx-02");
      expect(rx.map((g) => [g.records, g.findings])).toEqual([
        [5, 5],
        [5, 5],
      ]);
    });

    it("raises the total by exactly 50 for 50 concurrent increments (NFR14.4)", async () => {
      const before = value(await t.store.insuranceTotal());
      const results = await Promise.all(
        Array.from({ length: 50 }, () => t.store.incrementInsuranceTotal()),
      );
      expect(results.every((r) => r.ok)).toBe(true);
      expect(value(await t.store.insuranceTotal())).toBe(before + 50);
    });

    it("removes a 31-day-old run and keeps a 29-day-old one (BR6.6)", async () => {
      value(
        await t.store.recordDeletionRun({
          ranAt: new Date(t.now()).toISOString(),
          recordsDeleted: 0,
          status: "succeeded",
        }),
      );
      await t.advance(2 * DAY);
      value(
        await t.store.recordDeletionRun({
          ranAt: new Date(t.now()).toISOString(),
          recordsDeleted: 2,
          status: "failed",
        }),
      );
      await t.advance(29 * DAY);
      expect(value(await t.store.deleteOldRuns(t.now()))).toBe(1);
      expect(value(await t.store.deleteOldRuns(t.now()))).toBe(0);
    });

    it("answers the clock offset and the upkeep of every record table", async () => {
      expect(typeof value(await t.store.clockOffset())).toBe("number");
      const upkeep = value(await t.store.upkeep());
      expect(upkeep.map((u) => u.table).sort()).toEqual([
        "deletion_runs",
        "record_groups",
        "records",
      ]);
      expect(upkeep.every((u) => u.cleanupOn)).toBe(true);
    });
  });
}
