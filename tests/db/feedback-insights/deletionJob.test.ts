// Plan Step 19: the deletion job against the PostgreSQL record store, through the unit's deletion
// and writer role pools (S10, S11; BR6.3 to BR6.6; Infra R-01). The store's clock is moved with
// `record_clock.offset_seconds`, as the owner may in a test database (R-13). Synthetic records only.
import type { Pool } from "pg";
import { createDeletionJob } from "@/units/feedback-insights/deletion/deletionJob";
import { RECORD_RETENTION_MS } from "@/units/feedback-insights/model/record";
import {
  createRecordPool,
  type RecordPool,
  type RecordRole,
} from "@/units/feedback-insights/store/pg/pool";
import { createPgRecordStore } from "@/units/feedback-insights/store/pg/pgRecordStore";
import type { RecordStore } from "@/units/feedback-insights/store/recordStore";
import { registerFeedbackInsightsLabels } from "@/units/feedback-insights/telemetry/labels";
import { captureLogs, type CapturedLogs } from "../../unit/contracts/harness/logCapture";
import {
  syntheticGroups,
  syntheticRecord,
} from "../../unit/feedback-insights/store/syntheticRecords";
import {
  adminUrl,
  createRecordTestDatabase,
  describeDb,
  type RecordLogin,
  type RecordTestDatabase,
} from "./recordDbHarness";

jest.setTimeout(300_000);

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
let offsetSeconds = 0;
const clock = { now: () => Date.now() + offsetSeconds * 1000 };

async function setOffset(seconds: number) {
  offsetSeconds = seconds;
  await admin.query("UPDATE record_store.record_clock SET offset_seconds = $1", [seconds]);
}

if (adminUrl()) {
  beforeAll(async () => {
    registerFeedbackInsightsLabels();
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
  });
  afterAll(async () => {
    await Promise.all(pools.map((p) => p.end()));
    pools = [];
    await db.drop();
  });
}

let logs: CapturedLogs;

describeDb("the deletion job on PostgreSQL", () => {
  beforeEach(async () => {
    logs = captureLogs();
    await admin.query(
      "TRUNCATE record_store.records, record_store.record_groups, record_store.deletion_runs",
    );
    await setOffset(0);
  });
  afterEach(() => logs.stop());

  async function seed(count: number) {
    for (let i = 0; i < count; i += 1) {
      const record = syntheticRecord({ now: clock.now(), procedures: ["Appendicectomy"] });
      const stored = await store.storeRecord(record, syntheticGroups(record));
      if (!stored.ok) throw new Error(`seed failed: ${stored.error.code}`);
    }
  }

  it("S10: removes due records in batches, records the run and logs the gauges", async () => {
    await seed(3);
    const job = createDeletionJob({ deletion: store, clock });
    expect(await job.run()).toEqual({ ok: true, value: { processed: 0 } });
    await setOffset(Math.ceil(RECORD_RETENTION_MS / 1000) + 2 * 60 * 60);
    expect(await job.run()).toEqual({ ok: true, value: { processed: 3 } });
    const left = await admin.query("SELECT count(*)::int AS n FROM record_store.records");
    expect(left.rows[0].n).toBe(0);
    const runs = await admin.query(
      "SELECT records_deleted, status FROM record_store.deletion_runs ORDER BY ran_at",
    );
    // The first run is now 90 days old, so the second run removed it with the old runs (BR6.6).
    expect(runs.rows).toEqual([{ records_deleted: 3, status: "succeeded" }]);
    const gauges = logs.lines().filter((l) => l.event === "record-store.gauges");
    expect(gauges).toHaveLength(2);
    // The group-row count is the planner's estimate (Group 1), so only its presence is checked.
    expect(gauges[1]).toMatchObject({
      recordCount: 0,
      groupRowCount: expect.any(Number),
      clockOffsetSeconds: offsetSeconds,
    });
    expect(gauges[0]).toMatchObject({ recordCount: 3, clockOffsetSeconds: 0 });
  });

  it("a host clock outside the store's bounds logs clock-out-of-bounds and deletes nothing", async () => {
    await seed(1);
    const job = createDeletionJob({
      deletion: store,
      clock: { now: () => Date.now() + 3_600_000 },
    });
    const result = await job.run();
    expect(result.ok ? "ok" : result.error.code).toBe("INTERNAL");
    expect(logs.lines().find((l) => l.event === "unit.failure")).toMatchObject({
      step: "consented-record-deletion",
      reasonCode: "clock-out-of-bounds",
    });
    const left = await admin.query("SELECT count(*)::int AS n FROM record_store.records");
    expect(left.rows[0].n).toBe(1);
  });
});
