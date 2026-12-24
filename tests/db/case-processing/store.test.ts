// Step 14: the shared processing-store suite of Step 10 on PostgreSQL (TS-1, TS-2; BR2.4, BR2.8,
// BR4.1, BR5.3; NFR7.6). The same tests the in-memory store passes, on the real store with the two
// role pools. Synthetic data only.
import type { SessionId } from "@/contracts/types/ids";
import { runStoreSuite } from "../../unit/case-processing/store/storeSuite";
import { createCpTestDatabase, describeDb, type CpTestDatabase } from "./cpDbHarness";
import { bumpRevision, createTestStore, emptyTables, type TestStore } from "./pgStoreHarness";

jest.setTimeout(120_000);

describeDb("case-processing PostgreSQL store: shared suite", () => {
  let db: CpTestDatabase;
  let built: TestStore;
  let beforeWrite: ((sessionId: SessionId, attempt: number) => Promise<void>) | undefined;
  beforeAll(async () => {
    db = await createCpTestDatabase();
    built = await createTestStore(db, {
      hooks: { beforeWrite: async (sessionId, attempt) => beforeWrite?.(sessionId, attempt) },
    });
  });
  afterAll(async () => {
    await built.end();
    await db.drop();
  });

  runStoreSuite("postgresql", async () => {
    await emptyTables(db);
    return {
      store: built.store,
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      setBeforeWrite: (fn) => {
        beforeWrite = fn;
      },
      interfere: (sessionId) => bumpRevision(db, sessionId),
    };
  });
});
