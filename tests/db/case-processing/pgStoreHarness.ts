// The PostgreSQL processing store on a case-processing test database (code-generation Step 14):
// both role pools signed in with passwords made in the run, plain connections allowed on the
// throwaway server only, backoffs at the 1/10 time scale. Synthetic data only.
import { scaleMs, STORE_BACKOFFS_MS } from "@/contracts/server/config/processingConfig";
import type { SessionId } from "@/contracts/types/ids";
import { createJobClient } from "@/units/case-processing/store/pg/jobClient";
import { createOperationsClient } from "@/units/case-processing/store/pg/operationsClient";
import {
  createPgProcessingStore,
  type PgProcessingStore,
  type PgStoreHooks,
} from "@/units/case-processing/store/pg/pgStore";
import type { ProcessingPool } from "@/units/case-processing/store/pg/pool";
import type { CpTestDatabase } from "./cpDbHarness";

/** The test backoffs: 10, 20 and 40 ms. */
export const TEST_BACKOFFS_MS = STORE_BACKOFFS_MS.map((ms) => scaleMs(ms, 0.1));

/** A store with both pools, as the worker holds them. */
export interface TestStore {
  readonly store: PgProcessingStore;
  readonly operations: ProcessingPool;
  readonly job?: ProcessingPool;
  end(): Promise<void>;
}

/** Builds a store on `db`; `job: false` builds the app process's store (cp_operations only). */
export async function createTestStore(
  db: CpTestDatabase,
  options: { job?: boolean; hooks?: PgStoreHooks; sleep?: (ms: number) => Promise<void> } = {},
): Promise<TestStore> {
  const operations = createOperationsClient(
    {
      process: options.job === false ? "app" : "worker",
      operationsDatabaseUrl: await db.urlFor("cp_operations"),
    },
    { allowPlainConnection: true },
  );
  if (!operations.ok) throw new Error(operations.error.reason);
  let job: ProcessingPool | undefined;
  if (options.job !== false) {
    const made = createJobClient(
      { process: "worker", jobDatabaseUrl: await db.urlFor("cp_job") },
      { allowPlainConnection: true },
    );
    if (!made.ok) throw new Error(made.error.reason);
    job = made.value;
  }
  const store = await createPgProcessingStore({
    operations: operations.value,
    ...(job ? { job } : {}),
    backoffsMs: TEST_BACKOFFS_MS,
    ...(options.hooks ? { hooks: options.hooks } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
  });
  if (!store.ok) throw new Error(store.error.code);
  return {
    store: store.value,
    operations: operations.value,
    ...(job ? { job } : {}),
    async end() {
      await operations.value.pool.end();
      await job?.pool.end();
    },
  };
}

/** Empties every data table of the schema (as the administrator), between tests. */
export async function emptyTables(db: CpTestDatabase): Promise<void> {
  await db.admin().query(
    `TRUNCATE case_processing.processing_job, case_processing.session_processing,
                case_processing.processing_rate_count, case_processing.processing_closed_session,
                case_processing.scheduled_job_run, case_processing.worker_heartbeat`,
  );
}

/** Raises a session's revision outside any step, as a concurrent writer would. */
export async function bumpRevision(db: CpTestDatabase, sessionId: SessionId): Promise<void> {
  await db
    .admin()
    .query(
      "UPDATE case_processing.session_processing SET revision = revision + 1 WHERE session_id = $1",
      [sessionId],
    );
}
