// internal-ui code-generation Step 10: the shared label-draft store suite against the in-memory
// store. The PostgreSQL run is tests/db/test-set-quality/labelDrafts.test.ts. Synthetic data only.
import { InMemoryTestSetStore } from "@/units/test-set-quality/store/inMemoryStore";
import { storeContractDrafts } from "../store/storeContractDrafts";

const noWait = { delays: [0, 0, 0], sleep: async () => {} };

describe("in-memory test-set store (label drafts)", () => {
  storeContractDrafts(async () => {
    const store = new InMemoryTestSetStore({ retry: noWait });
    return { store, close: () => store.close() };
  });
});
