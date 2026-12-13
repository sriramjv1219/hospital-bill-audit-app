// feedback-insights (founder decision after Group 1): the four role clients over a fake role pool —
// the function each one calls, its parameters, the mapping of rows, and failures passed through
// unchanged (security-design section 2). No database; synthetic values only.
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import type { RecordPool } from "@/units/feedback-insights/store/pg/pool";
import { createDeletionClient } from "@/units/feedback-insights/store/pg/deletionClient";
import { createPgRecordStore } from "@/units/feedback-insights/store/pg/pgRecordStore";
import { createReaderClient } from "@/units/feedback-insights/store/pg/readerClient";
import { createTotalClient } from "@/units/feedback-insights/store/pg/totalClient";
import { createWriterClient } from "@/units/feedback-insights/store/pg/writerClient";
import { syntheticGroups, syntheticRecord } from "./syntheticRecords";

const NOW = Date.UTC(2026, 0, 1, 12);
const DOWN = fail("STORE_UNAVAILABLE", "record store unavailable");

function fakePool(answer: Result<Record<string, unknown>[]>) {
  const query = jest.fn(async () => answer);
  return { pool: { role: "writer", query, end: jest.fn() } as unknown as RecordPool, query };
}

describe("writer client", () => {
  it("stores the record with its group rows in snake case, and answers inserted", async () => {
    const { pool, query } = fakePool(ok([{ inserted: true }]));
    const record = syntheticRecord({
      now: NOW,
      procedures: ["appendectomy"],
      findings: [{ rating: "wrong", reason: "amount-wrong" }],
    });
    const groups = syntheticGroups(record);
    expect(await createWriterClient(pool).storeRecord(record, groups)).toEqual({
      ok: true,
      value: { inserted: true },
    });
    const [text, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(text).toContain("record_store.store_record(");
    expect(params[0]).toBe(record.recordId);
    expect(params[1]).toBe(record.deleteBy);
    expect(JSON.parse(params[2] as string)).toEqual(record);
    const sent = JSON.parse(params[3] as string) as Record<string, unknown>[];
    expect(sent[0]).toMatchObject({
      record_id: record.recordId,
      finding_ref: "F1",
      rating: "wrong",
      reason: "amount-wrong",
    });
    expect(Object.keys(sent[0]).sort()).toEqual([
      "check_id",
      "city_key",
      "delete_by",
      "finding_ref",
      "hospital_key",
      "procedure",
      "rating",
      "reason",
      "record_first",
      "record_id",
    ]);
  });

  it("sends null for an unrated group row and answers not inserted for a repeat", async () => {
    const { pool, query } = fakePool(ok([{ inserted: false }]));
    const record = syntheticRecord({ now: NOW });
    expect(await createWriterClient(pool).storeRecord(record, syntheticGroups(record))).toEqual({
      ok: true,
      value: { inserted: false },
    });
    const sent = JSON.parse(
      (query.mock.calls[0] as unknown as [string, unknown[]])[1][3] as string,
    );
    expect(sent[0]).toMatchObject({ rating: null, reason: null });
  });

  it("raises the total and passes failures through", async () => {
    expect(
      await createWriterClient(fakePool(ok([{ total: 7 }])).pool).incrementInsuranceTotal(),
    ).toEqual({ ok: true, value: 7 });
    const down = createWriterClient(fakePool(DOWN).pool);
    expect(await down.incrementInsuranceTotal()).toEqual(DOWN);
    const record = syntheticRecord({ now: NOW });
    expect(await down.storeRecord(record, syntheticGroups(record))).toEqual(DOWN);
  });
});

describe("reader client", () => {
  it("maps group, Other and total rows, with hidden counts kept null", async () => {
    const { pool, query } = fakePool(
      ok([
        {
          row_kind: "group",
          hospital_key: "h",
          city_key: "c",
          procedure: "p",
          check_id: "chk_dup-01",
          records: "5",
          findings: "6",
          helpful: 1,
          not_helpful: 2,
          wrong: 1,
          unrated: 2,
          reasons: { "amount-wrong": 1 },
        },
        {
          row_kind: "group",
          hospital_key: "h",
          city_key: "c",
          procedure: "p",
          check_id: "chk_dup-02",
          records: 5,
          findings: 5,
          helpful: null,
          not_helpful: null,
          wrong: null,
          unrated: null,
          reasons: null,
        },
        {
          row_kind: "other",
          hospital_key: null,
          city_key: null,
          procedure: null,
          check_id: null,
          records: null,
          findings: null,
          helpful: null,
          not_helpful: null,
          wrong: null,
          unrated: null,
          reasons: null,
        },
        {
          row_kind: "other",
          hospital_key: null,
          city_key: null,
          procedure: null,
          check_id: null,
          records: 6,
          findings: 7,
          helpful: 1,
          not_helpful: 0,
          wrong: 0,
          unrated: 6,
          reasons: {},
        },
        {
          row_kind: "total",
          hospital_key: null,
          city_key: null,
          procedure: null,
          check_id: null,
          records: 11,
          findings: null,
          helpful: null,
          not_helpful: null,
          wrong: null,
          unrated: null,
          reasons: null,
        },
        {
          row_kind: "total",
          hospital_key: null,
          city_key: null,
          procedure: null,
          check_id: null,
          records: null,
          findings: null,
          helpful: null,
          not_helpful: null,
          wrong: null,
          unrated: null,
          reasons: null,
        },
      ]),
    );
    const rows = await createReaderClient(pool).groupedCounts(NOW);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("grouped_counts($1::timestamptz)"), [
      new Date(NOW).toISOString(),
    ]);
    expect(rows).toEqual({
      ok: true,
      value: [
        {
          rowKind: "group",
          hospitalKey: "h",
          cityKey: "c",
          procedure: "p",
          checkId: "chk_dup-01",
          records: 5,
          findings: 6,
          ratings: { helpful: 1, notHelpful: 2, wrong: 1, unrated: 2 },
          reasons: { "amount-wrong": 1 },
        },
        {
          rowKind: "group",
          hospitalKey: "h",
          cityKey: "c",
          procedure: "p",
          checkId: "chk_dup-02",
          records: 5,
          findings: 5,
          ratings: { helpful: 0, notHelpful: 0, wrong: 0, unrated: 0 },
          reasons: {},
        },
        { rowKind: "other", records: null, findings: null, ratings: null, reasons: null },
        {
          rowKind: "other",
          records: 6,
          findings: 7,
          ratings: { helpful: 1, notHelpful: 0, wrong: 0, unrated: 6 },
          reasons: {},
        },
        { rowKind: "total", records: 11 },
        { rowKind: "total", records: null },
      ],
    });
    expect(await createReaderClient(fakePool(DOWN).pool).groupedCounts(NOW)).toEqual(DOWN);
  });
});

describe("deletion client", () => {
  it("calls each deletion and gauge function with its parameters", async () => {
    const { pool, query } = fakePool(ok([{ n: "3" }]));
    const d = createDeletionClient(pool);
    expect(await d.deleteDueRecords(NOW, 500)).toEqual({ ok: true, value: 3 });
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining("delete_due_records"), [
      new Date(NOW).toISOString(),
      500,
    ]);
    expect(await d.countDueRecords(NOW, 300)).toEqual({ ok: true, value: 3 });
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining("count_due_records"), [
      new Date(NOW).toISOString(),
      300,
    ]);
    expect(await d.clockOffset()).toEqual({ ok: true, value: 3 });
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining("record_clock_offset()"), []);
    expect(await d.deleteOldRuns(NOW)).toEqual({ ok: true, value: 3 });
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining("delete_old_runs"), [
      new Date(NOW).toISOString(),
    ]);
  });

  it("refuses a grace that is not a finite number without a call", async () => {
    const { pool, query } = fakePool(ok([{ n: 0 }]));
    const refused = await createDeletionClient(pool).countDueRecords(NOW, Number.NaN);
    expect(refused).toEqual({
      ok: false,
      error: { code: "VALIDATION_FAILED", reason: "invalid-argument" },
    });
    expect(query).not.toHaveBeenCalled();
  });

  it("maps the store size, the upkeep rows and records a run", async () => {
    const size = fakePool(ok([{ store_bytes: "1024", record_count: "2", group_row_count: "4" }]));
    expect(await createDeletionClient(size.pool).storeSize()).toEqual({
      ok: true,
      value: { storeBytes: 1024, recordCount: 2, groupRowCount: 4 },
    });
    const upkeep = fakePool(
      ok([
        { table_name: "records", cleanup_age_hours: "2", cleanup_on: true },
        { table_name: "record_groups", cleanup_age_hours: null, cleanup_on: true },
      ]),
    );
    expect(await createDeletionClient(upkeep.pool).upkeep()).toEqual({
      ok: true,
      value: [
        { table: "records", cleanupAgeHours: 2, cleanupOn: true },
        { table: "record_groups", cleanupAgeHours: null, cleanupOn: true },
      ],
    });
    const run = fakePool(ok([]));
    const ranAt = new Date(NOW).toISOString();
    expect(
      await createDeletionClient(run.pool).recordDeletionRun({
        ranAt,
        recordsDeleted: 4,
        status: "ok",
      } as never),
    ).toEqual({ ok: true, value: undefined });
    expect(run.query).toHaveBeenCalledWith(expect.stringContaining("record_deletion_run"), [
      ranAt,
      4,
      "ok",
    ]);
  });

  it("passes every failure through", async () => {
    const d = createDeletionClient(fakePool(DOWN).pool);
    const results = [
      await d.deleteDueRecords(NOW, 500),
      await d.storeSize(),
      await d.upkeep(),
      await d.recordDeletionRun({
        ranAt: new Date(NOW).toISOString(),
        recordsDeleted: 0,
        status: "failed",
      } as never),
      await d.clockOffset(),
    ];
    for (const r of results) expect(r).toEqual(DOWN);
  });
});

describe("total client and the composed store", () => {
  it("reads the total, passes failures through, and composes the four roles", async () => {
    expect(await createTotalClient(fakePool(ok([{ total: "12" }])).pool).insuranceTotal()).toEqual({
      ok: true,
      value: 12,
    });
    expect(await createTotalClient(fakePool(DOWN).pool).insuranceTotal()).toEqual(DOWN);
    const roles = {
      writer: fakePool(ok([{ total: 1 }])),
      reader: fakePool(ok([])),
      deletion: fakePool(ok([{ n: 0 }])),
      total: fakePool(ok([{ total: 9 }])),
    };
    const store = createPgRecordStore({
      writer: roles.writer.pool,
      reader: roles.reader.pool,
      deletion: roles.deletion.pool,
      total: roles.total.pool,
    });
    await store.incrementInsuranceTotal();
    await store.groupedCounts(NOW);
    await store.clockOffset();
    expect(await store.insuranceTotal()).toEqual({ ok: true, value: 9 });
    for (const role of Object.values(roles)) expect(role.query).toHaveBeenCalledTimes(1);
  });
});
