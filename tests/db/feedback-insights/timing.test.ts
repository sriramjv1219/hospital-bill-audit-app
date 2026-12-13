// Plan Step 21 (database job): record-store timing against real PostgreSQL (NFR1.2, NFR2.1,
// NFR14.2, NFR14.3; NFR Design R-15, R-19).
//   - FEEDBACK_INSIGHTS_PERF=short (default): 15,000 records in the typical mix (about 24 group rows
//     a record); the quality view and one deletion batch of 500.
//   - FEEDBACK_INSIGHTS_PERF=full: about 150,000 records in the heavy mix (95% typical, 5% at the
//     maximum shape of 1,000 rows; about 11 million group rows); 20 quality-view requests with the
//     "Other" pass, a 500-record batch within 4 s and the 2,000-record catch-up within 10 s.
// Each result line, with the stored size per record and per group row beside the 400-byte estimate
// (R-19), is appended to FEEDBACK_INSIGHTS_PERF_RESULTS when set. The targets are asserted exactly
// with FEEDBACK_INSIGHTS_PERF_STRICT=1 (nightly and release), since a CI runner is not the final
// host; otherwise they are recorded with whether each was met. The store is filled with made-up
// rows by the test database's superuser; every timed call goes through the unit's role clients.
import { appendFile } from "node:fs/promises";
import type { Pool } from "pg";
import { createDeletionJob } from "@/units/feedback-insights/deletion/deletionJob";
import {
  createRecordPool,
  type RecordPool,
  type RecordRole,
} from "@/units/feedback-insights/store/pg/pool";
import { createPgRecordStore } from "@/units/feedback-insights/store/pg/pgRecordStore";
import { MAX_DELETION_BATCH, type RecordStore } from "@/units/feedback-insights/store/recordStore";
import { syntheticRecord } from "../../unit/feedback-insights/store/syntheticRecords";
import {
  adminUrl,
  createRecordTestDatabase,
  describeDb,
  type RecordLogin,
  type RecordTestDatabase,
} from "./recordDbHarness";

const FULL = process.env.FEEDBACK_INSIGHTS_PERF === "full";
const STRICT = process.env.FEEDBACK_INSIGHTS_PERF_STRICT === "1";
const PLAN = FULL
  ? { records: 150_000, heavyShare: 0.05, qualityRequests: 20, catchUp: 2_000 }
  : { records: 15_000, heavyShare: 0, qualityRequests: 5, catchUp: 0 };
const TARGETS = {
  qualityViewP95Ms: 5_000,
  batch500Ms: 4_000,
  catchUp2000Ms: 10_000,
  groupRowBytesEstimate: 400,
};
jest.setTimeout(FULL ? 3_600_000 : 600_000);

const LOGIN: Record<RecordRole, RecordLogin> = {
  writer: "hbc_rec_writer",
  reader: "hbc_rec_reader",
  deletion: "hbc_rec_deletion",
  total: "hbc_rec_total",
};

let db: RecordTestDatabase;
let admin: Pool;
let pools: RecordPool[] = [];
let store: RecordStore;

async function record(result: Record<string, unknown>): Promise<void> {
  const line = JSON.stringify({
    at: new Date().toISOString(),
    form: FULL ? "full" : "short",
    ...result,
  });
  console.info(`[feedback-insights perf] ${line}`);
  const file = process.env.FEEDBACK_INSIGHTS_PERF_RESULTS;
  if (file) await appendFile(file, `${line}\n`);
}

function p95(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

/**
 * Fills the store: record bodies from one synthetic record, and group rows in the typical shape
 * (10 findings, 2 procedures, `chk_dup-01` on every finding and `chk_qty-01` on two: 24 rows) or
 * the maximum shape (50 findings, 10 procedures, 2 check IDs: 1,000 rows) for the heavy share.
 */
async function fill(records: number, heavyShare: number): Promise<void> {
  const now = Date.now();
  const body = syntheticRecord({ now, hospital: "Synthetic Hospital", city: "Synthetic City" });
  const heavyEvery = heavyShare > 0 ? Math.round(1 / heavyShare) : 0;
  const chunk = 5_000;
  for (let from = 1; from <= records; from += chunk) {
    const to = Math.min(records, from + chunk - 1);
    await admin.query(
      `INSERT INTO record_store.records (record_id, delete_by, schema_version, body)
       SELECT 'r' || lpad(i::text, 21, '0'), now() + interval '89 days', 1, $3::jsonb
       FROM generate_series($1::int, $2::int) AS i`,
      [from, to, JSON.stringify(body)],
    );
    await admin.query(
      `INSERT INTO record_store.record_groups
         (record_id, finding_ref, procedure, check_id, hospital_key, city_key, delete_by,
          rating, reason, record_first)
       SELECT 'r' || lpad(i::text, 21, '0'), 'F' || f, 'procedure ' || ((i + p * 7) % 40),
              c.check_id, 'hospital ' || (i % 60), 'city ' || (i % 12), now() + interval '89 days',
              CASE WHEN f % 3 = 0 THEN 'wrong' WHEN f % 3 = 1 THEN 'helpful' END,
              CASE WHEN f % 3 = 0 THEN 'amount-wrong' END,
              f = 1
       FROM generate_series($1::int, $2::int) AS i
       CROSS JOIN LATERAL (SELECT $3::int > 0 AND i % $3::int = 0 AS heavy) AS h
       CROSS JOIN LATERAL generate_series(1, CASE WHEN h.heavy THEN 50 ELSE 10 END) AS f
       CROSS JOIN LATERAL generate_series(0, CASE WHEN h.heavy THEN 9 ELSE 1 END) AS p
       CROSS JOIN LATERAL (
         SELECT 'chk_dup-01'::text AS check_id
         UNION ALL
         SELECT 'chk_qty-01' WHERE h.heavy OR f <= 2
       ) AS c`,
      [from, to, heavyEvery],
    );
  }
  await admin.query("ANALYZE record_store.records");
  await admin.query("ANALYZE record_store.record_groups");
}

/** Makes `count` records due now, the heavy ones first when there are any. */
async function makeDue(count: number): Promise<void> {
  await admin.query(
    `UPDATE record_store.records SET delete_by = now() - interval '1 minute'
     WHERE record_id IN (
       SELECT record_id FROM record_store.records ORDER BY record_id DESC LIMIT $1
     )`,
    [count],
  );
  await admin.query(
    `UPDATE record_store.record_groups g SET delete_by = r.delete_by
     FROM record_store.records r WHERE g.record_id = r.record_id AND r.delete_by < now()`,
  );
}

if (adminUrl()) {
  beforeAll(async () => {
    db = await createRecordTestDatabase();
    admin = db.admin();
    const made: Partial<Record<RecordRole, RecordPool>> = {};
    for (const role of Object.keys(LOGIN) as RecordRole[]) {
      const pool = createRecordPool(role, {
        connectionString: await db.urlFor(LOGIN[role]),
        max: role === "total" ? 1 : 4,
        profile: "test",
      });
      if (!pool.ok) throw new Error(pool.error.reason);
      made[role] = pool.value;
      pools.push(pool.value);
    }
    store = createPgRecordStore(made as Record<RecordRole, RecordPool>);
    const t0 = performance.now();
    await fill(PLAN.records, PLAN.heavyShare);
    await record({
      test: "fill",
      records: PLAN.records,
      fillMs: Math.round(performance.now() - t0),
    });
  });
  afterAll(async () => {
    await Promise.all(pools.map((p) => p.end()));
    pools = [];
    await db.drop();
  });
}

describeDb("record-store timing against PostgreSQL", () => {
  it("records the stored size per record and per group row (R-19)", async () => {
    const sizes = await admin.query(
      `SELECT pg_total_relation_size('record_store.records')::bigint AS record_bytes,
              pg_total_relation_size('record_store.record_groups')::bigint AS group_bytes,
              (SELECT count(*) FROM record_store.records)::bigint AS records,
              (SELECT count(*) FROM record_store.record_groups)::bigint AS group_rows`,
    );
    const row = sizes.rows[0];
    const records = Number(row.records);
    const groupRows = Number(row.group_rows);
    const perGroupRow = Math.round(Number(row.group_bytes) / groupRows);
    await record({
      test: "stored-size",
      records,
      groupRows,
      groupRowsPerRecord: Number((groupRows / records).toFixed(1)),
      bytesPerRecord: Math.round(Number(row.record_bytes) / records),
      bytesPerGroupRow: perGroupRow,
      groupRowBytesEstimate: TARGETS.groupRowBytesEstimate,
    });
    expect(records).toBe(PLAN.records);
    expect(groupRows).toBeGreaterThan(records);
  });

  it(`the quality view, ${PLAN.qualityRequests} requests through the reader role (NFR1.2)`, async () => {
    const timings: number[] = [];
    for (let i = 0; i < PLAN.qualityRequests; i += 1) {
      const t = performance.now();
      const view = await store.groupedCounts(Date.now());
      timings.push(performance.now() - t);
      expect(view.ok).toBe(true);
      if (view.ok) expect(view.value.some((r) => r.rowKind === "total")).toBe(true);
    }
    const p95Ms = Math.round(p95(timings));
    await record({
      test: "quality-view",
      requests: timings.length,
      p95Ms,
      maxMs: Math.round(Math.max(...timings)),
      targetP95Ms: TARGETS.qualityViewP95Ms,
      meets: p95Ms <= TARGETS.qualityViewP95Ms,
      strict: STRICT,
    });
    if (STRICT) expect(p95Ms).toBeLessThanOrEqual(TARGETS.qualityViewP95Ms);
  });

  it("one deletion batch of 500 through the deletion role (NFR2.1)", async () => {
    await makeDue(MAX_DELETION_BATCH);
    const t = performance.now();
    const deleted = await store.deleteDueRecords(Date.now(), MAX_DELETION_BATCH);
    const batchMs = Math.round(performance.now() - t);
    expect(deleted).toEqual({ ok: true, value: MAX_DELETION_BATCH });
    await record({
      test: "deletion-batch-500",
      batchMs,
      targetMs: TARGETS.batch500Ms,
      meets: batchMs <= TARGETS.batch500Ms,
      strict: STRICT,
    });
    if (STRICT) expect(batchMs).toBeLessThanOrEqual(TARGETS.batch500Ms);
  });

  (FULL ? it : it.skip)("the 2,000-record catch-up in the heavy mix (NFR14.3)", async () => {
    await makeDue(PLAN.catchUp);
    const job = createDeletionJob({ deletion: store, clock: { now: () => Date.now() } });
    const t = performance.now();
    const run = await job.run();
    const catchUpMs = Math.round(performance.now() - t);
    expect(run).toEqual({ ok: true, value: { processed: PLAN.catchUp } });
    await record({
      test: "catch-up-2000",
      catchUpMs,
      targetMs: TARGETS.catchUp2000Ms,
      meets: catchUpMs <= TARGETS.catchUp2000Ms,
      strict: STRICT,
    });
    if (STRICT) expect(catchUpMs).toBeLessThanOrEqual(TARGETS.catchUp2000Ms);
  });
});
