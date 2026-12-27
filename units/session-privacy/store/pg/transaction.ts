import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import {
  inDeadlineTransaction,
  type PgCallOptions,
  type PgPoolLike,
  type PgTx,
} from "@/contracts/server/store/pgTransaction";
import type { StoreCall } from "@/units/session-privacy/store/store";

/*
 * session-privacy's use of the contracts deadline wrapper (code-generation Step 11;
 * reliability-design section 2, R-05): every store call is one explicit transaction with the time
 * left set before each statement and a deadline check before COMMIT. The wrapper lives in contracts
 * because the PostgreSQL GuardedSessionStore uses the same one.
 */

export type { PgTx } from "@/contracts/server/store/pgTransaction";

/** Runs `work` as one deadline transaction on `pool`. */
export function sessionTransaction<T>(
  pool: PgPoolLike,
  call: StoreCall | undefined,
  work: (tx: PgTx) => Promise<T>,
  mapError?: PgCallOptions["mapError"],
): Promise<Result<T>> {
  return inDeadlineTransaction(pool, { deadline: call?.deadline, mapError }, work);
}
