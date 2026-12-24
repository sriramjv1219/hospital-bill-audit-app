import "server-only";
import type { PoolClient } from "pg";
import type { RateGroup } from "@/units/case-processing/store/store";

/*
 * The route rate count (security-design section 2; R-11; code-generation Step 13): one upsert keyed
 * by session and route group, at most two rows a session. A window older than `windowMs` starts
 * again in place with count 1; otherwise the count rises. The caller runs it inside the session
 * lock after the closed-session marker check (security-design section 3).
 */

/** The upsert; parameters: session, group, window length in seconds. Answers the new count. */
export const RATE_COUNT_UPSERT = `
INSERT INTO case_processing.processing_rate_count AS r (session_id, route_group, window_start, count)
VALUES ($1, $2, clock_timestamp(), 1)
ON CONFLICT (session_id, route_group) DO UPDATE SET
  window_start = CASE
    WHEN r.window_start <= clock_timestamp() - make_interval(secs => $3) THEN clock_timestamp()
    ELSE r.window_start
  END,
  count = CASE
    WHEN r.window_start <= clock_timestamp() - make_interval(secs => $3) THEN 1
    ELSE r.count + 1
  END
RETURNING count`;

/** Runs the upsert on a client already inside the session lock; answers the new count. */
export async function upsertRateCount(
  client: PoolClient,
  sessionId: string,
  group: RateGroup,
  windowMs: number,
): Promise<number> {
  const { rows } = await client.query<{ count: number }>(RATE_COUNT_UPSERT, [
    sessionId,
    group,
    windowMs / 1000,
  ]);
  return Number(rows[0]!.count);
}
