import "@/units/feedback-insights/boundary";
import type { RecordStore } from "@/units/feedback-insights/store/recordStore";
import type { RecordPool } from "@/units/feedback-insights/store/pg/pool";
import { createDeletionClient } from "@/units/feedback-insights/store/pg/deletionClient";
import { createReaderClient } from "@/units/feedback-insights/store/pg/readerClient";
import { createTotalClient } from "@/units/feedback-insights/store/pg/totalClient";
import { createWriterClient } from "@/units/feedback-insights/store/pg/writerClient";

/** The four role pools, one per credential. */
export interface RecordRolePools {
  readonly writer: RecordPool;
  readonly reader: RecordPool;
  readonly deletion: RecordPool;
  readonly total: RecordPool;
}

/**
 * All four role clients over their own pools, composed for the conformance tests. Production code
 * never composes them: each module takes only its own role's client (security-design section 2).
 */
export function createPgRecordStore(pools: RecordRolePools): RecordStore {
  return {
    ...createWriterClient(pools.writer),
    ...createReaderClient(pools.reader),
    ...createDeletionClient(pools.deletion),
    ...createTotalClient(pools.total),
  };
}
