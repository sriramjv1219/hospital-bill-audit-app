import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import { STORE_POLICY } from "@/contracts/server/retry/policies";
import {
  inRetriedDeadlineTransaction,
  type PgCallOptions,
  type PgPoolLike,
  type PgTx,
} from "@/contracts/server/store/pgTransaction";
import type { StoreCall } from "@/units/session-privacy/store/store";

/*
 * session-privacy's use of the contracts deadline wrapper (code-generation Step 11;
 * reliability-design section 2, R-05; NFR3.2; code-generation review-01 R-03): every store call is
 * one explicit transaction with the time left set before each statement and a deadline check
 * before COMMIT, retried under `STORE_POLICY`: 5 s per attempt, capped by the caller's deadline,
 * up to 3 retries at 100, 200 and 400 ms, each made only when its wait and a full attempt still
 * fit in the time left. The wrapper lives in contracts because the PostgreSQL GuardedSessionStore
 * uses the same one.
 *
 * How a repeat stays safe:
 *
 * - `repeat-safe` operations (the reads; `markIdleSkipped`, `endingWrite`, `confirmOwner` and
 *   `requestDiscard`, which write fixed values or add once) are retried after any
 *   `STORE_UNAVAILABLE`, including a lost `COMMIT` answer, because a repeat counts nothing twice
 *   and answers what the row now holds;
 * - `once` operations (counters, attempt counts, claims, the ENDING write, family writes, the alert
 *   flags, the deletion and the take of the call counts) are retried only after a failure known to
 *   have been rolled back: no connection, a failed `BEGIN` or statement, a cancelled statement, or
 *   the deadline check before `COMMIT`. A failure at `COMMIT` itself is answered at once, so a
 *   write the server may have applied is never applied twice.
 */

export type { PgTx } from "@/contracts/server/store/pgTransaction";

/** How a store operation may be repeated after a lost `COMMIT` answer (see the file comment). */
export type RepeatKind = "repeat-safe" | "once";

/** Runs `work` as one retried deadline transaction on `pool`. */
export function sessionTransaction<T>(
  pool: PgPoolLike,
  call: StoreCall | undefined,
  repeat: RepeatKind,
  work: (tx: PgTx) => Promise<T>,
  mapError?: PgCallOptions["mapError"],
  sleep?: (ms: number) => Promise<void>,
): Promise<Result<T>> {
  return inRetriedDeadlineTransaction(
    pool,
    {
      policy: STORE_POLICY,
      repeatSafe: repeat === "repeat-safe",
      deadline: call?.deadline,
      mapError,
      ...(sleep ? { sleep } : {}),
    },
    work,
  );
}
