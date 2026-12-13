// Plan Step 8: the record-store conformance suite against the PostgreSQL functions, through the
// unit's own four role clients and pools (each signed in as its own role).
import type { Pool } from "pg";
import {
  createRecordPool,
  type RecordPool,
  type RecordRole,
} from "@/units/feedback-insights/store/pg/pool";
import { createPgRecordStore } from "@/units/feedback-insights/store/pg/pgRecordStore";
import type { RecordStore } from "@/units/feedback-insights/store/recordStore";
import {
  recordStoreConformance,
  type ConformanceTarget,
} from "../../unit/feedback-insights/store/conformance";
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
let advanced = 0;

async function setOffset(seconds: number) {
  await admin.query("UPDATE record_store.record_clock SET offset_seconds = $1", [seconds]);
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
  });
  afterAll(async () => {
    await Promise.all(pools.map((p) => p.end()));
    pools = [];
    await db.drop();
  });
}

function pgTarget(): ConformanceTarget {
  return {
    get store() {
      return store;
    },
    now: () => Date.now() + advanced * 1000,
    async advance(ms) {
      advanced += Math.round(ms / 1000);
      await setOffset(advanced);
    },
    async reset() {
      advanced = 0;
      await admin.query(
        "TRUNCATE record_store.records, record_store.record_groups, record_store.deletion_runs",
      );
      await admin.query("UPDATE record_store.insurance_total SET count = 0");
      await setOffset(0);
    },
  };
}

describeDb("record store on PostgreSQL", () => {
  recordStoreConformance("PostgreSQL", pgTarget);
});
