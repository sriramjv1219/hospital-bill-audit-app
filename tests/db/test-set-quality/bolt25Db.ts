// The Bolt 25 database-and-file-area harness (code-generation Steps 31 and 35): the unit over the
// PostgreSQL store with every role on a database of its own, and the S3-compatible file area as
// each credential sees it (the web app's for the unit, the job's for the sweep and retry, the
// render credential for the render job). A fake clock starts at the real time, because the file
// area stamps objects with the real time. Synthetic data only.
import type { TestSetRole } from "@/units/test-set-quality/config";
import type { TestSetQualityDeps } from "@/units/test-set-quality";
import { ok } from "@/contracts/server/errors/result";
import type { ObjectStore } from "@/units/test-set-quality/files/objectStore";
import { createTestSetPool, type TestSetPool } from "@/units/test-set-quality/store/pg/pool";
import { PgTestSetStore } from "@/units/test-set-quality/store/pg/pgStore";
import { FakeClock, makeHarness, type Harness } from "../../unit/test-set-quality/harness";
import { ADMIN, OPS_A, OPS_B, SUPPORT } from "../../unit/test-set-quality/scenario";
import { storeAs } from "./s3Harness";
import type { TsTestDatabase } from "./tsDbHarness";

const noWait = { delays: [0, 0, 0], sleep: async () => {} };

/** The PostgreSQL store with a pool for each role. */
export async function pgStoreAllRoles(db: TsTestDatabase): Promise<PgTestSetStore> {
  const pools: Partial<Record<TestSetRole, TestSetPool>> = {};
  for (const role of ["app", "job", "export", "render"] as const) {
    const made = createTestSetPool(role, {
      connectionString: await db.urlFor(`hbc_ts_${role}`),
      allowPlainConnection: true,
      max: 4,
    });
    if (!made.ok) throw new Error(made.error.reason);
    pools[role] = made.value;
  }
  return new PgTestSetStore(pools, { retry: noWait });
}

/** The Bolt 25 harness over both containers. */
export interface DbHarness extends Omit<Harness, "files"> {
  readonly files: ObjectStore;
  readonly pg: PgTestSetStore;
  readonly jobFiles: ObjectStore;
  readonly renderFiles: ObjectStore;
}

/** Builds the unit over PostgreSQL and the web credential, beta on, with a decision in force. */
export async function dbHarness(
  db: TsTestDatabase,
  options: {
    readonly files?: ObjectStore;
    readonly quotas?: { working?: number };
    /** Any other part of the unit (Bolt 26: the export credential's view and the build seams). */
    readonly overrides?: Partial<TestSetQualityDeps>;
  } = {},
): Promise<DbHarness> {
  const pg = await pgStoreAllRoles(db);
  const clock = new FakeClock(Date.now());
  const files = options.files ?? storeAs("web");
  const h = makeHarness({
    store: pg as never,
    files,
    usage: { usedBytes: async () => ok(options.quotas ? 96 : 0) },
    ...(options.quotas ? { quotas: options.quotas } : {}),
    clock,
    betaEnabled: true,
    ...options.overrides,
  });
  h.access
    .grant(OPS_A, "ops")
    .grant(OPS_B, "ops")
    .grant(ADMIN, "domain-admin")
    .grant(SUPPORT, "support");
  const decided = await h.unit.recordTestSetupDecision(OPS_A);
  if (!decided.ok) throw new Error(`decision: ${decided.error.code}`);
  return {
    ...h,
    store: pg as never,
    files,
    clock,
    pg,
    jobFiles: storeAs("job"),
    renderFiles: storeAs("render"),
  };
}

/** Empties every test-set table (admin), between tests. */
export async function truncateAll(db: TsTestDatabase): Promise<void> {
  await db.admin()
    .query(`TRUNCATE test_set.ts_label_draft, test_set.ts_reconciliation, test_set.ts_label,
    test_set.ts_upload_session, test_set.ts_bill_file, test_set.ts_answer_key,
    test_set.ts_test_bill, test_set.ts_consent, test_set.ts_residency_decision,
    test_set.ts_deletion_event, test_set.ts_withdrawal, test_set.ts_file_deletion_pending,
    test_set.ts_beta_handover_key, test_set.ts_export_archive, test_set.ts_export_archive_bill,
    test_set.ts_promotion_record, test_set.ts_accuracy_run, test_set.ts_accuracy_export`);
}

const down = { ok: false as const, error: { code: "STORE_UNAVAILABLE" as const, reason: "down" } };

/** A file area whose deletes fail while `failing()` is true. */
export function failingDeletes(files: ObjectStore, failing: () => boolean): ObjectStore {
  return {
    put: (k, b, o) => files.put(k, b, o),
    get: (k, r) => files.get(k, r),
    getBytes: (k, m) => files.getBytes(k, m),
    exists: (k) => files.exists(k),
    delete: async (k) => (failing() ? down : files.delete(k)),
    list: (p) => files.list(p),
    listObjects: (p) => files.listObjects(p),
  };
}
