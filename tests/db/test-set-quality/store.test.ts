// Step 11: the shared store suite against the PostgreSQL store, signed in as hbc_ts_app on a
// database of its own, plus the mapping of raw database errors.
import { okVoid } from "@/contracts/server/errors/result";
import type { TestSetRole } from "@/units/test-set-quality/config";
import { createTestSetPool } from "@/units/test-set-quality/store/pg/pool";
import { PgTestSetStore } from "@/units/test-set-quality/store/pg/pgStore";
import { bill, storeContract } from "../../unit/test-set-quality/store/storeContract";
import { storeContractBolt25 } from "../../unit/test-set-quality/store/storeContractBolt25";
import { storeContractBolt26 } from "../../unit/test-set-quality/store/storeContractBolt26";
import { createTsTestDatabase, describeDb, type TsTestDatabase } from "./tsDbHarness";

jest.setTimeout(120_000);

const noWait = { delays: [0, 0, 0], sleep: async () => {} };

async function poolOf(db: TsTestDatabase, role: TestSetRole) {
  const held = createTestSetPool(role, {
    connectionString: await db.urlFor(`hbc_ts_${role}`),
    allowPlainConnection: true,
    max: 2,
  });
  if (!held.ok) throw new Error(held.error.reason);
  return held.value;
}

/** The app role only, as the web app holds it. */
async function pgStore(db: TsTestDatabase): Promise<PgTestSetStore> {
  return new PgTestSetStore({ app: await poolOf(db, "app") }, { retry: noWait });
}

/** Every role, so the Bolt 25 cases run each call under the role that makes it in production. */
async function pgStoreAllRoles(db: TsTestDatabase): Promise<PgTestSetStore> {
  return new PgTestSetStore(
    {
      app: await poolOf(db, "app"),
      job: await poolOf(db, "job"),
      export: await poolOf(db, "export"),
      render: await poolOf(db, "render"),
    },
    { retry: noWait },
  );
}

describeDb("PostgreSQL test-set store", () => {
  let db: TsTestDatabase;
  beforeAll(async () => {
    db = await createTsTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });

  const fresh = async () => {
    const admin = db.admin();
    await admin.query(`TRUNCATE test_set.ts_label_draft, test_set.ts_reconciliation, test_set.ts_label, test_set.ts_upload_session,
        test_set.ts_bill_file, test_set.ts_answer_key, test_set.ts_test_bill, test_set.ts_consent,
        test_set.ts_residency_decision, test_set.ts_deletion_event, test_set.ts_withdrawal,
        test_set.ts_file_deletion_pending, test_set.ts_beta_handover_key, test_set.ts_export_archive,
        test_set.ts_export_archive_bill, test_set.ts_promotion_record, test_set.ts_accuracy_run,
        test_set.ts_accuracy_export`);
    const store = await pgStoreAllRoles(db);
    return { store, close: () => store.close() };
  };

  describe("shared suite", () => {
    storeContract(fresh);
  });

  describe("shared suite (Bolt 25, each call under its production role)", () => {
    storeContractBolt25(fresh);
  });

  describe("shared suite (Bolt 26, each call under its production role)", () => {
    storeContractBolt26(fresh);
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
