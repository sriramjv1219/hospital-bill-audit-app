// Shared tear-down for the throwaway test databases. `Pool.end()` resolves once its clients are
// removed from the pool, not once their connections have closed, so `DROP DATABASE … WITH (FORCE)`
// can still find a closing backend and terminate it. PostgreSQL then sends that client a FATAL
// 57P01 ("terminating connection due to administrator command"); pg-pool re-emits it on the pool,
// and a pool with no error listener crashes the test run. This helper ends the pools, waits for
// their backends to leave (bounded), and only then forces the drop. Synthetic data only.
import { Pool } from "pg";

/** Registers a pool for tear-down: a terminated idle connection during the drop is expected. */
export function quietPool(pool: Pool): Pool {
  pool.on("error", () => undefined);
  return pool;
}

/** Ends `pools`, waits up to `waitMs` for the database's other backends to go, then drops it. */
export async function dropTestDatabase(
  base: string,
  name: string,
  pools: readonly Pool[],
  waitMs = 5_000,
): Promise<void> {
  await Promise.all(pools.map((p) => p.end().catch(() => undefined)));
  const dropper = quietPool(new Pool({ connectionString: base, max: 1 }));
  try {
    const until = Date.now() + waitMs;
    for (;;) {
      const { rows } = await dropper.query<{ n: string }>(
        "SELECT count(*) AS n FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
        [name],
      );
      if (Number(rows[0]?.n ?? 0) === 0 || Date.now() >= until) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await dropper.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  } finally {
    await dropper.end();
  }
}
