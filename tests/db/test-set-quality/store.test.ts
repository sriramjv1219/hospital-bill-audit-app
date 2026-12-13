// Step 11: the shared store suite against the PostgreSQL store, signed in as hbc_ts_app on a
// database of its own, plus the mapping of raw database errors.
import { okVoid } from "@/contracts/server/errors/result";
import { createTestSetPool } from "@/units/test-set-quality/store/pg/pool";
import { PgTestSetStore } from "@/units/test-set-quality/store/pg/pgStore";
import { bill, storeContract } from "../../unit/test-set-quality/store/storeContract";
import { createTsTestDatabase, describeDb, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(120_000);

const noWait = { delays: [0, 0, 0], sleep: async () => {} };

async function pgStore(db: TsTestDatabase): Promise<PgTestSetStore> {
  const app = createTestSetPool("app", {
    connectionString: await db.urlFor("hbc_ts_app"),
    allowPlainConnection: true,
    max: 2,
  });
  if (!app.ok) throw new Error(app.error.reason);
  return new PgTestSetStore({ app: app.value }, { retry: noWait });
}

describeDb("PostgreSQL test-set store", () => {
  let db: TsTestDatabase;
  beforeAll(async () => {
    db = await createTsTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });

  describe("shared suite", () => {
    storeContract(async () => {
      const admin = db.admin();
      await admin.query(`TRUNCATE test_set.ts_reconciliation, test_set.ts_label, test_set.ts_upload_session,
        test_set.ts_bill_file, test_set.ts_answer_key, test_set.ts_test_bill, test_set.ts_consent,
        test_set.ts_residency_decision, test_set.ts_deletion_event`);
      const store = await pgStore(db);
      return { store, close: () => store.close() };
    });
  });

  it("retries a raw serialization failure (40001) and maps a check violation to VALIDATION_FAILED", async () => {
    const store = await pgStore(db);
    try {
      let n = 0;
      const retried = await store.transaction("app", async () => {
        n += 1;
        if (n === 1) throw Object.assign(new Error("could not serialize"), { code: "40001" });
        return okVoid();
      });
      expect(retried.ok).toBe(true);
      expect(n).toBe(2);
      const bad = await store.transaction("app", async (tx) => {
        await tx.insertBill({
          ...bill(),
          coverage: { ...bill().coverage, documentFormat: "photo" },
        });
        return okVoid();
      });
      expect(bad.ok).toBe(false);
      if (!bad.ok) expect(bad.error.code).toBe("VALIDATION_FAILED");
    } finally {
      await store.close();
    }
  });

  it("answers STORE_UNAVAILABLE for a role the process does not hold, and when the server is gone", async () => {
    const store = await pgStore(db);
    const job = await store.transaction("job", async () => okVoid());
    expect(job.ok).toBe(false);
    await store.close();
    const gone = createTestSetPool("app", {
      connectionString: "postgres://hbc_ts_app:x@127.0.0.1:1/none",
      allowPlainConnection: true,
    });
    if (!gone.ok) throw new Error("pool");
    const down = new PgTestSetStore({ app: gone.value }, { retry: noWait });
    const answer = await down.transaction("app", async () => okVoid());
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error.code).toBe("STORE_UNAVAILABLE");
    expect((await down.ping()).ok).toBe(false);
    await down.close();
  });

  it("refuses a connection string without verified TLS", async () => {
    const answer = createTestSetPool("app", { connectionString: "postgres://u:p@db.example/x" });
    expect(answer.ok).toBe(false);
    const verified = createTestSetPool("app", {
      connectionString: "postgres://u:p@db.example/x?sslmode=verify-full",
    });
    expect(verified.ok).toBe(true);
    if (verified.ok) await verified.value.pool.end();
  });
});
