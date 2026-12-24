import "server-only";
import type { Pool, PoolClient } from "pg";
import { realSleep, type Millis, type Sleep } from "@/units/case-processing/boundary";
import type { Result } from "@/contracts/types/errors";
import type { JobId, SessionId } from "@/contracts/types/ids";
import { fail, internal, ok, okVoid } from "@/contracts/server/errors/result";
import { STORE_BACKOFFS_MS } from "@/contracts/server/config/processingConfig";
import type { ProcessingJobRecord } from "@/units/case-processing/model/records";
import { byQueueOrder, FINAL_STATES, isFinal } from "@/units/case-processing/model/states";
import {
  applyPatch,
  jobPatchAllowed,
  sessionPatchAllowed,
} from "@/units/case-processing/store/grants";
import { onePerSession } from "@/units/case-processing/store/inMemoryStore";
import type { ProcessingPool } from "@/units/case-processing/store/pg/pool";
import { upsertRateCount } from "@/units/case-processing/store/pg/rateCount";
import {
  JOB_SELECT,
  jobFromRow,
  jobInsert,
  jobSet,
  SESSION_SELECT,
  sessionFromRow,
  sessionInsert,
  sessionSet,
} from "@/units/case-processing/store/pg/rows";
import {
  MAX_REDECIDES,
  type FencedWrite,
  type JobPatch,
  type PinnedLabel,
  type ProcessingStore,
  type QueueGauge,
  type RateGroup,
  type SessionChange,
  type SessionDecision,
  type SessionStepAnswer,
  type SessionStepOptions,
  type SessionView,
  type StoreActor,
} from "@/units/case-processing/store/store";

/*
 * The PostgreSQL processing store (code-generation Step 13; TS-1, TS-2; NFR1.3, NFR3.8, NFR3.9,
 * NFR6.1, NFR7.6, NFR14.3, NFR14.6; performance-design sections 2 and 4; security-design sections 1
 * to 4). The same port and the same decisions as the in-memory store:
 *
 * - every session step is one transaction that first takes the session lock,
 *   `pg_advisory_xact_lock(hashtextextended('cp:' || session_id, 0))`, held until the transaction
 *   ends; a work step then checks the closed-session marker inside the lock (security-design
 *   section 3), and the write succeeds only while `revision` is unchanged, raising it by 1 (BR2.8);
 * - a worker's write is fenced by `WHERE job_id = $1 AND lease_token = $2` (BR5.3);
 * - the claim takes the oldest queued job with `FOR UPDATE SKIP LOCKED`, so two workers never take
 *   one job, and sets `started_at` on the first claim only (BR2.4, BR3.8);
 * - every duration is a parameter (`make_interval(secs => $n)`), never text in a statement.
 *
 * Each role's calls use that role's pool, so the database's column grants hold the line too: a
 * write outside a role's grants is refused by the database (42501) as well as by the check before
 * it. A connection failure or a timed-out statement is tried again after 100, 200 and 400 ms (scaled)
 * and then answers STORE_UNAVAILABLE (NFR3.8); a refused write answers INTERNAL. No statement text,
 * parameter or row is ever logged or put in an error reason.
 */

/** Test hooks of the PostgreSQL store. */
export interface PgStoreHooks {
  /** Awaited inside a session step between its decision and its write, with the lock held. */
  beforeWrite?(sessionId: SessionId, attempt: number): Promise<void>;
}

/** What the PostgreSQL store is built with. */
export interface PgStoreOptions {
  /** The `cp_operations` pool: every process. */
  readonly operations: ProcessingPool;
  /** The `cp_job` pool: the worker only. */
  readonly job?: ProcessingPool;
  /** Backoffs before each second try, already scaled (TS-5). */
  readonly backoffsMs?: readonly number[];
  readonly sleep?: Sleep;
  readonly hooks?: PgStoreHooks;
}

const JOB_TABLE = "case_processing.processing_job";
const SESSION_TABLE = "case_processing.session_processing";
const RATE_TABLE = "case_processing.processing_rate_count";
const CLOSED_TABLE = "case_processing.processing_closed_session";
const SESSION_LOCK = "SELECT pg_advisory_xact_lock(hashtextextended('cp:' || $1::text, 0))";
const FINAL_LIST = [...FINAL_STATES].map((state) => `'${state}'`).join(", ");

const UNAVAILABLE = () => fail("STORE_UNAVAILABLE", "processing store unavailable");

/** An error the database answered because the write itself is not allowed: never tried again. */
function isRefusal(error: unknown): boolean {
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && (code.startsWith("23") || code.startsWith("42"));
}

/** A decision the store refused before writing anything. */
class Refused extends Error {}

type StepOutcome<T> = SessionStepAnswer<T> | "conflict";

/** The processing store on PostgreSQL. */
export class PgProcessingStore implements ProcessingStore {
  private readonly operations: Pool;
  private readonly job?: Pool;
  private readonly backoffs: readonly number[];
  private readonly sleep: Sleep;
  private readonly hooks: PgStoreHooks;
  /** The database clock less this process's clock, refreshed on every view read. */
  private clockOffset = 0;

  constructor(options: PgStoreOptions) {
    if (options.operations.role !== "cp_operations") throw new Error("not the cp_operations pool");
    if (options.job && options.job.role !== "cp_job") throw new Error("not the cp_job pool");
    this.operations = options.operations.pool;
    this.job = options.job?.pool;
    this.backoffs = options.backoffsMs ?? STORE_BACKOFFS_MS;
    this.sleep = options.sleep ?? realSleep;
    this.hooks = options.hooks ?? {};
  }

  /** The database's clock, as this process last measured it. */
  now(): Millis {
    return Date.now() + this.clockOffset;
  }

  /** Measures the database clock; called once at start-up and on every view read. */
  async syncClock(): Promise<Result<void>> {
    return this.attempt(this.operations, async (client) => {
      const before = Date.now();
      const { rows } = await client.query<{ now: number }>("SELECT clock_timestamp() AS now");
      this.noteClock(Number(rows[0]!.now), before);
    });
  }

  private noteClock(databaseNow: number, before: number): void {
    const after = Date.now();
    this.clockOffset = databaseNow - Math.round((before + after) / 2);
  }

  private poolFor(actor: StoreActor): Pool | undefined {
    return actor === "operations" ? this.operations : this.job;
  }

  /** The gauges share the `cp_job` pool in the worker (performance-design section 4). */
  private gaugePool(): Pool {
    return this.job ?? this.operations;
  }

  /**
   * Runs `work` on one connection, trying again on a connection failure or a timed-out statement,
   * then answering STORE_UNAVAILABLE; a refused write answers INTERNAL at once.
   */
  private async attempt<T>(
    pool: Pool,
    work: (client: PoolClient) => Promise<T>,
  ): Promise<Result<T>> {
    for (let attempt = 0; ; attempt += 1) {
      let client: PoolClient | undefined;
      try {
        client = await pool.connect();
        return ok(await work(client));
      } catch (error) {
        if (error instanceof Refused) return internal(error.message);
        if (isRefusal(error)) return internal("the processing store refused a write");
        const backoff = this.backoffs[attempt];
        if (backoff === undefined) return UNAVAILABLE();
        await this.sleep(backoff);
      } finally {
        client?.release();
      }
    }
  }

  /** `attempt` inside one transaction, rolled back on any failure. */
  private transaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<Result<T>> {
    return this.attempt(pool, async (client) => {
      await client.query("BEGIN");
      try {
        const value = await work(client);
        await client.query("COMMIT");
        return value;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    });
  }

  private async readView(client: PoolClient, sessionId: SessionId): Promise<SessionView> {
    const before = Date.now();
    const processing = await client.query(
      `SELECT ${SESSION_SELECT} FROM ${SESSION_TABLE} WHERE session_id = $1`,
      [sessionId],
    );
    const jobs = await client.query(
      `SELECT ${JOB_SELECT} FROM ${JOB_TABLE} WHERE session_id = $1`,
      [sessionId],
    );
    const clock = await client.query<{ now: number }>("SELECT clock_timestamp() AS now");
    const now = Number(clock.rows[0]!.now);
    this.noteClock(now, before);
    const row = processing.rows[0];
    return {
      sessionId,
      ...(row ? { processing: sessionFromRow(row) } : {}),
      jobs: jobs.rows.map(jobFromRow).sort(byQueueOrder),
      now,
    };
  }

  async readSession(sessionId: SessionId): Promise<Result<SessionView>> {
    return this.attempt(this.operations, (client) => this.readView(client, sessionId));
  }

  async isClosed(sessionId: SessionId): Promise<Result<boolean>> {
    return this.attempt(this.operations, async (client) => {
      const { rowCount } = await client.query(
        `SELECT 1 FROM ${CLOSED_TABLE} WHERE session_id = $1`,
        [sessionId],
      );
      return (rowCount ?? 0) > 0;
    });
  }

  async sessionStep<T>(
    sessionId: SessionId,
    options: SessionStepOptions,
    decide: (view: SessionView) => SessionDecision<T>,
  ): Promise<Result<SessionStepAnswer<T>>> {
    if (options.actor === "job" && options.work) return internal("the job role never starts work");
    const pool = this.poolFor(options.actor);
    if (!pool) return internal("this process holds no cp_job credential");
    for (let attempt = 0; attempt <= MAX_REDECIDES; attempt += 1) {
      const outcome = await this.attempt(pool, (client) =>
        this.stepOnce(client, sessionId, options, decide, attempt),
      );
      if (!outcome.ok) return outcome;
      if (outcome.value !== "conflict") return ok(outcome.value);
    }
    return fail("STORE_UNAVAILABLE", "the session changed on every try");
  }

  /** One try of a session step, in one transaction; "conflict" means read and decide again. */
  private async stepOnce<T>(
    client: PoolClient,
    sessionId: SessionId,
    options: SessionStepOptions,
    decide: (view: SessionView) => SessionDecision<T>,
    attempt: number,
  ): Promise<StepOutcome<T>> {
    await client.query("BEGIN");
    let done = false;
    const end = async (sql: "COMMIT" | "ROLLBACK") => {
      done = true;
      await client.query(sql);
    };
    try {
      await client.query(SESSION_LOCK, [sessionId]);
      if (options.work) {
        const closed = await client.query(`SELECT 1 FROM ${CLOSED_TABLE} WHERE session_id = $1`, [
          sessionId,
        ]);
        if ((closed.rowCount ?? 0) > 0) {
          await end("ROLLBACK");
          return { kind: "closed" };
        }
      }
      if (options.fence && !(await this.fenceHolds(client, sessionId, options.fence))) {
        await end("ROLLBACK");
        return { kind: "fenced" };
      }
      const view = await this.readView(client, sessionId);
      let decision: SessionDecision<T>;
      try {
        decision = decide(view);
      } catch {
        throw new Refused("a session step's decision failed");
      }
      if (!decision.change) {
        await end("COMMIT");
        return { kind: "decided", result: decision.result };
      }
      await this.hooks.beforeWrite?.(sessionId, attempt);
      const written = await this.write(client, sessionId, view, decision.change, options);
      if (written !== "ok") {
        await end("ROLLBACK");
        return written;
      }
      // The two exclusion constraints are checked here (deferred); a breach answers INTERNAL.
      await end("COMMIT");
      return { kind: "decided", result: decision.result };
    } catch (error) {
      if (!done) await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }

  private async fenceHolds(
    client: PoolClient,
    sessionId: SessionId,
    fence: NonNullable<SessionStepOptions["fence"]>,
  ): Promise<boolean> {
    const { rowCount } = await client.query(
      `SELECT 1 FROM ${JOB_TABLE} WHERE job_id = $1 AND lease_token = $2 AND session_id = $3`,
      [fence.jobId, fence.leaseToken, sessionId],
    );
    return (rowCount ?? 0) > 0;
  }

  /** The writes of one step, checked as the in-memory store checks them, then fenced by the database. */
  private async write(
    client: PoolClient,
    sessionId: SessionId,
    view: SessionView,
    change: SessionChange,
    options: SessionStepOptions,
  ): Promise<"ok" | "conflict" | { kind: "fenced" }> {
    const current = view.processing;
    if (change.createProcessing) {
      if (options.actor !== "operations") throw new Refused("only the operations role creates");
      if (current) return "conflict";
    } else if (!current) {
      // A worker never creates the record; with it gone the session was deleted (BR5.3).
      if (options.actor === "job") throw new Refused("no processing record");
      return "conflict";
    }
    if (change.processing && !sessionPatchAllowed(options.actor, change.processing)) {
      throw new Refused("a write outside the role's processing columns");
    }
    if (change.insertJobs?.length && options.actor !== "operations") {
      throw new Refused("only the operations role inserts jobs");
    }
    const known = new Map(view.jobs.map((job) => [job.jobId, job]));
    if (change.insertJobs?.some((job) => job.sessionId !== sessionId || known.has(job.jobId))) {
      throw new Refused("a job of another session, or one already held");
    }
    const next = new Map(known);
    for (const job of change.insertJobs ?? []) next.set(job.jobId, job);
    const updates: { jobId: JobId; patch: JobPatch; target: "own" | "held" }[] = [];
    for (const { jobId, patch } of change.updateJobs ?? []) {
      const job = known.get(jobId);
      if (!job || isFinal(job.state)) return "conflict";
      const target = options.fence?.jobId === jobId ? "own" : "held";
      if (options.actor === "job" && target === "held" && job.state !== "held") return "conflict";
      if (!jobPatchAllowed(options.actor, target, patch)) {
        throw new Refused("a write outside the role's job columns");
      }
      updates.push({ jobId, patch, target });
      next.set(jobId, applyPatch(job, patch));
    }
    if (!onePerSession([...next.values()])) {
      throw new Refused("a session would hold two active or two held jobs");
    }

    if (change.createProcessing) {
      const record = applyPatch(change.createProcessing, change.processing ?? {});
      const parts = sessionInsert({ ...record, revision: 0 });
      const created = await client.query(
        `INSERT INTO ${SESSION_TABLE} (${parts.columns}) VALUES (${parts.placeholders})
         ON CONFLICT (session_id) DO NOTHING`,
        parts.values,
      );
      if ((created.rowCount ?? 0) === 0) return "conflict";
    } else {
      const parts = sessionSet(change.processing ?? {}, 3);
      const raised = await client.query(
        `UPDATE ${SESSION_TABLE} SET ${["revision = revision + 1", ...parts.set].join(", ")}
         WHERE session_id = $1 AND revision = $2`,
        [sessionId, current!.revision, ...parts.values],
      );
      if ((raised.rowCount ?? 0) === 0) return "conflict";
    }
    for (const job of change.insertJobs ?? []) {
      const parts = jobInsert(job);
      await client.query(
        `INSERT INTO ${JOB_TABLE} (${parts.columns}) VALUES (${parts.placeholders})`,
        parts.values,
      );
    }
    for (const { jobId, patch, target } of updates) {
      const parts = jobSet(patch, 3);
      if (parts.set.length === 0) continue;
      const conditions = [`job_id = $1`, `session_id = $2`, `state NOT IN (${FINAL_LIST})`];
      const values: unknown[] = [jobId, sessionId, ...parts.values];
      if (target === "own" && options.fence) {
        values.push(options.fence.leaseToken);
        conditions.push(`lease_token = $${values.length}`);
      }
      if (options.actor === "job" && target === "held") conditions.push(`state = 'held'`);
      const updated = await client.query(
        `UPDATE ${JOB_TABLE} SET ${parts.set.join(", ")} WHERE ${conditions.join(" AND ")}`,
        values,
      );
      if ((updated.rowCount ?? 0) === 0) return target === "own" ? { kind: "fenced" } : "conflict";
    }
    return "ok";
  }

  async claimNext(holder: string, leaseMs: number): Promise<Result<ProcessingJobRecord | null>> {
    if (!this.job) return internal("this process holds no cp_job credential");
    return this.attempt(this.job, async (client) => {
      const { rows } = await client.query(
        `WITH next AS (
           SELECT job_id FROM ${JOB_TABLE} WHERE state = 'queued'
           ORDER BY queued_at, job_id LIMIT 1 FOR UPDATE SKIP LOCKED
         )
         UPDATE ${JOB_TABLE} j
            SET state = 'running',
                lease_holder = $1,
                lease_token = j.lease_token + 1,
                lease_expires_at = clock_timestamp() + make_interval(secs => $2),
                started_at = coalesce(j.started_at, clock_timestamp())
           FROM next
          WHERE j.job_id = next.job_id
        RETURNING ${JOB_SELECT.split(", ")
          .map((column) => `j.${column}`)
          .join(", ")}`,
        [holder, leaseMs / 1000],
      );
      return rows[0] ? jobFromRow(rows[0]) : null;
    });
  }

  async renewLease(jobId: JobId, leaseToken: number, leaseMs: number): Promise<FencedWrite> {
    if (!this.job) return internal("this process holds no cp_job credential");
    return this.attempt(this.job, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE ${JOB_TABLE} SET lease_expires_at = clock_timestamp() + make_interval(secs => $3)
         WHERE job_id = $1 AND lease_token = $2 AND state = 'running'`,
        [jobId, leaseToken, leaseMs / 1000],
      );
      return (rowCount ?? 0) > 0;
    });
  }

  async writeJob(jobId: JobId, leaseToken: number, patch: JobPatch): Promise<FencedWrite> {
    if (!this.job) return internal("this process holds no cp_job credential");
    if (!jobPatchAllowed("job", "own", patch)) return internal("a write outside the job columns");
    const parts = jobSet(patch, 3);
    if (parts.set.length === 0) return internal("an empty job write");
    return this.attempt(this.job, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE ${JOB_TABLE} SET ${parts.set.join(", ")}
         WHERE job_id = $1 AND lease_token = $2 AND state NOT IN (${FINAL_LIST})`,
        [jobId, leaseToken, ...parts.values],
      );
      return (rowCount ?? 0) > 0;
    });
  }

  async pinRuleVersion(
    jobId: JobId,
    leaseToken: number,
    sessionId: SessionId,
    label: PinnedLabel,
  ): Promise<Result<PinnedLabel | null>> {
    const pool = this.job;
    if (!pool) return internal("this process holds no cp_job credential");
    return this.transaction(pool, async (client) => {
      const fence = await client.query(
        `SELECT 1 FROM ${JOB_TABLE} WHERE job_id = $1 AND lease_token = $2 AND session_id = $3
         FOR UPDATE`,
        [jobId, leaseToken, sessionId],
      );
      if ((fence.rowCount ?? 0) === 0) return null;
      // First writer wins (BR4.1).
      await client.query(
        `UPDATE ${SESSION_TABLE} SET rule_library_version = $2, rules_from_fallback = $3
         WHERE session_id = $1 AND rule_library_version IS NULL`,
        [sessionId, label.ruleLibraryVersion, label.rulesFromFallback],
      );
      const stored = await client.query<{
        rule_library_version: string | null;
        rules_from_fallback: boolean;
      }>(
        `SELECT rule_library_version, rules_from_fallback FROM ${SESSION_TABLE} WHERE session_id = $1`,
        [sessionId],
      );
      const row = stored.rows[0];
      if (!row?.rule_library_version) return null;
      await client.query(
        `UPDATE ${JOB_TABLE} SET rule_library_version = $3 WHERE job_id = $1 AND lease_token = $2`,
        [jobId, leaseToken, row.rule_library_version],
      );
      return {
        ruleLibraryVersion: row.rule_library_version,
        rulesFromFallback: row.rules_from_fallback,
      };
    });
  }

  async markPhotoPagesSeen(
    jobId: JobId,
    leaseToken: number,
    sessionId: SessionId,
  ): Promise<FencedWrite> {
    if (!this.job) return internal("this process holds no cp_job credential");
    return this.attempt(this.job, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE ${SESSION_TABLE} s SET photo_pages_seen = true
           FROM ${JOB_TABLE} j
          WHERE s.session_id = $3 AND j.session_id = s.session_id
            AND j.job_id = $1 AND j.lease_token = $2`,
        [jobId, leaseToken, sessionId],
      );
      return (rowCount ?? 0) > 0;
    });
  }

  async expiredJobs(limit: number): Promise<Result<ProcessingJobRecord[]>> {
    return this.attempt(this.operations, async (client) => {
      const { rows } = await client.query(
        `SELECT ${JOB_SELECT} FROM ${JOB_TABLE}
         WHERE state = 'running' AND lease_expires_at < clock_timestamp()
         ORDER BY lease_expires_at, job_id LIMIT $1`,
        [limit],
      );
      return rows.map(jobFromRow);
    });
  }

  async takeOver(
    jobId: JobId,
    holder: string,
    leaseMs: number,
  ): Promise<Result<ProcessingJobRecord | null>> {
    return this.attempt(this.operations, async (client) => {
      const { rows } = await client.query(
        `UPDATE ${JOB_TABLE}
            SET lease_token = lease_token + 1,
                lease_holder = $2,
                lease_expires_at = clock_timestamp() + make_interval(secs => $3)
          WHERE job_id = $1 AND state = 'running' AND lease_expires_at < clock_timestamp()
        RETURNING ${JOB_SELECT}`,
        [jobId, holder, leaseMs / 1000],
      );
      return rows[0] ? jobFromRow(rows[0]) : null;
    });
  }

  async strandedHeldSessions(limit: number): Promise<Result<SessionId[]>> {
    return this.attempt(this.operations, async (client) => {
      const { rows } = await client.query<{ session_id: SessionId }>(
        `SELECT session_id FROM ${JOB_TABLE}
         WHERE state IN ('held', 'queued', 'running')
         GROUP BY session_id
         HAVING bool_or(state = 'held') AND NOT bool_or(state IN ('queued', 'running'))
         ORDER BY session_id LIMIT $1`,
        [limit],
      );
      return rows.map((row) => row.session_id);
    });
  }

  async countRate(
    sessionId: SessionId,
    group: RateGroup,
    windowMs: number,
  ): Promise<Result<number | "closed">> {
    return this.transaction(this.operations, async (client) => {
      await client.query(SESSION_LOCK, [sessionId]);
      const closed = await client.query(`SELECT 1 FROM ${CLOSED_TABLE} WHERE session_id = $1`, [
        sessionId,
      ]);
      if ((closed.rowCount ?? 0) > 0) return "closed" as const;
      return upsertRateCount(client, sessionId, group, windowMs);
    });
  }

  async closeSession(sessionId: SessionId, markerTtlMs: number): Promise<Result<void>> {
    const done = await this.transaction(this.operations, async (client) => {
      await client.query(SESSION_LOCK, [sessionId]);
      await client.query(
        `DELETE FROM ${CLOSED_TABLE}
         WHERE closed_at < clock_timestamp() - make_interval(secs => $1)`,
        [markerTtlMs / 1000],
      );
      await client.query(
        `INSERT INTO ${CLOSED_TABLE} (session_id, closed_at) VALUES ($1, clock_timestamp())
         ON CONFLICT (session_id) DO NOTHING`,
        [sessionId],
      );
    });
    return done.ok ? okVoid() : done;
  }

  async deleteSessionRecords(sessionId: SessionId): Promise<Result<void>> {
    const done = await this.transaction(this.operations, async (client) => {
      await client.query(`DELETE FROM ${JOB_TABLE} WHERE session_id = $1`, [sessionId]);
      await client.query(`DELETE FROM ${SESSION_TABLE} WHERE session_id = $1`, [sessionId]);
      await client.query(`DELETE FROM ${RATE_TABLE} WHERE session_id = $1`, [sessionId]);
    });
    return done.ok ? okVoid() : done;
  }

  async remainingRecords(sessionId: SessionId): Promise<Result<number>> {
    return this.attempt(this.operations, async (client) => {
      const { rows } = await client.query<{ n: number }>(
        `SELECT (SELECT count(*) FROM ${JOB_TABLE} WHERE session_id = $1)
              + (SELECT count(*) FROM ${SESSION_TABLE} WHERE session_id = $1)
              + (SELECT count(*) FROM ${RATE_TABLE} WHERE session_id = $1) AS n`,
        [sessionId],
      );
      return Number(rows[0]!.n);
    });
  }

  async queueGauge(): Promise<Result<QueueGauge>> {
    return this.attempt(this.gaugePool(), async (client) => {
      const { rows } = await client.query<{ queued: number; oldest_ms: number | null }>(
        `SELECT count(*)::int AS queued,
                (extract(epoch FROM clock_timestamp() - min(queued_at)) * 1000)::float8 AS oldest_ms
         FROM ${JOB_TABLE} WHERE state = 'queued'`,
      );
      const row = rows[0]!;
      return {
        queued: Number(row.queued),
        oldestAgeMs: row.oldest_ms === null ? 0 : Math.max(0, Math.round(Number(row.oldest_ms))),
      };
    });
  }

  async runningCount(holder: string): Promise<Result<number>> {
    return this.attempt(this.gaugePool(), async (client) => {
      const { rows } = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${JOB_TABLE} WHERE state = 'running' AND lease_holder = $1`,
        [holder],
      );
      return Number(rows[0]!.n);
    });
  }
}

/** Builds the PostgreSQL store and measures the database clock once. */
export async function createPgProcessingStore(
  options: PgStoreOptions,
): Promise<Result<PgProcessingStore>> {
  const store = new PgProcessingStore(options);
  const synced = await store.syncClock();
  return synced.ok ? ok(store) : synced;
}
