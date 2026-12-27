import "server-only";
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { Deadline } from "@/contracts/server/deadline";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { entitiesOwnedBy, type OwnerUnit } from "@/contracts/server/registry/sessionKeyed";
import { STORE_POLICY } from "@/contracts/server/retry/policies";
import { ids } from "@/contracts/server/schemas/primitives";
import {
  GUARDED_MARKER_TTL_MS,
  type ClosingOptions,
  type DeadlineOptions,
  type GuardedEntity,
  type GuardedSessionStore,
  type IncrementOptions,
  type InsertedValue,
} from "@/contracts/server/store/guardedSessionStore";
import { checkOwnerSchema } from "@/contracts/server/store/ownerSchemaTemplate";
import {
  inDeadlineTransaction,
  type PgPoolLike,
  type PgTx,
} from "@/contracts/server/store/pgTransaction";

/*
 * The PostgreSQL GuardedSessionStore (session-privacy security-design section 3; change note
 * CN-SP17; R-03, R-07, R-17 of the NFR Design; code-generation Step 12). One instance per owner, on
 * that owner's own schema (`session_<owner>`) and its own role's pool, so session-privacy never
 * reads another owner's values. It behaves like the in-memory store:
 *
 * - every operation is one explicit transaction under its deadline (the contracts wrapper), so a
 *   call past its deadline is cancelled on the server and never applied;
 * - writes take a transaction-scoped shared advisory lock on the owner and session, and
 *   `markClosed` and `deleteSession` take it exclusive, so a close waits for writes already under way
 *   and every later write sees the marker, whichever process it comes from (contracts BR5.9);
 * - `list` answers rows in `seq` order (insertion order);
 * - an expired row or marker is absent on read before `remove_expired()` removes it, and an expired
 *   counter starts again from 0;
 * - values are checked with the owner's zod schema on every write and every read.
 *
 * No value, key or statement is ever logged or put in an error reason.
 */

/** What the store is built with. */
export interface PgGuardedSessionStoreOptions {
  readonly owner: OwnerUnit;
  /** The owner's schema, such as `session_feedback_insights`. */
  readonly schema: string;
  /** The owner's own role pool (`session_<owner>_app` or `_worker`). */
  readonly pool: PgPoolLike;
}

const LIVE = "(expires_at IS NULL OR expires_at > now())";

/** Thrown inside a transaction to roll it back with an answer. */
class Answer extends Error {
  constructor(readonly result: Result<never>) {
    super("answer");
  }
}

/** The PostgreSQL GuardedSessionStore of one owner. */
export class PgGuardedSessionStore implements GuardedSessionStore {
  readonly owner: OwnerUnit;
  private readonly schema: string;
  private readonly pool: PgPoolLike;
  private readonly allowed: ReadonlySet<string>;
  private readonly created = new Map<string, GuardedEntity<unknown>>();

  constructor(options: PgGuardedSessionStoreOptions) {
    this.owner = options.owner;
    this.schema = checkOwnerSchema(options.schema);
    this.pool = options.pool;
    this.allowed = new Set(entitiesOwnedBy(options.owner));
  }

  entity<T>(name: string, schema: z.ZodType<T>): GuardedEntity<T> {
    if (!this.allowed.has(name)) {
      throw new Error(`${name} is not a session-keyed entity of ${this.owner}`);
    }
    const known = this.created.get(name);
    if (known) return known as GuardedEntity<T>;
    const entity = this.makeEntity(name, schema);
    this.created.set(name, entity as GuardedEntity<unknown>);
    return entity;
  }

  createdEntities(): readonly string[] {
    return [...this.created.keys()];
  }

  markClosed(sessionId: SessionId, options: ClosingOptions): Promise<Result<void>> {
    return this.run(sessionId, options, async (tx) => {
      await this.lock(tx, sessionId, "exclusive");
      await this.upsertMarker(tx, sessionId, options.now);
      return okVoid();
    });
  }

  isClosed(sessionId: SessionId, options: DeadlineOptions = {}): Promise<Result<boolean>> {
    return this.run(sessionId, options, async (tx) => ok(await this.closed(tx, sessionId)));
  }

  deleteSession(sessionId: SessionId, options: ClosingOptions): Promise<Result<void>> {
    return this.run(sessionId, options, async (tx) => {
      await this.lock(tx, sessionId, "exclusive");
      await tx.query(`DELETE FROM ${this.schema}.guarded_row WHERE session_id = $1`, [sessionId]);
      await this.upsertMarker(tx, sessionId, options.now);
      return okVoid();
    });
  }

  // ---------- internals ----------

  private makeEntity<T>(name: string, schema: z.ZodType<T>): GuardedEntity<T> {
    const s = this.schema;
    const valid = (value: unknown): Result<T> => {
      const parsed = schema.safeParse(value);
      return parsed.success ? ok(parsed.data) : fail("VALIDATION_FAILED", `invalid ${name} value`);
    };
    const read = (value: unknown): T => {
      const parsed = schema.safeParse(value);
      if (!parsed.success) throw new Answer(fail("INTERNAL", `stored ${name} value is invalid`));
      return parsed.data;
    };
    const open = async (tx: PgTx, sessionId: SessionId) => {
      await this.lock(tx, sessionId, "shared");
      if (await this.closed(tx, sessionId)) {
        throw new Answer(fail("SESSION_INVALID", "session deletion has started"));
      }
    };
    const dropExpired = (tx: PgTx, sessionId: SessionId, key: string) =>
      tx.query(
        `DELETE FROM ${s}.guarded_row WHERE entity = $1 AND session_id = $2 AND key = $3
         AND expires_at IS NOT NULL AND expires_at <= now()`,
        [name, sessionId, key],
      );
    return {
      name,
      putIfOpen: (sessionId, key, value, options = {}) => {
        const checked = valid(value);
        if (!checked.ok) return Promise.resolve(checked);
        return this.run(sessionId, options, async (tx) => {
          await open(tx, sessionId);
          await tx.query(
            `INSERT INTO ${s}.guarded_row (entity, session_id, key, value) VALUES ($1, $2, $3, $4)
             ON CONFLICT (entity, session_id, key)
             DO UPDATE SET value = EXCLUDED.value, expires_at = NULL`,
            [name, sessionId, key, JSON.stringify(checked.value)],
          );
          return okVoid();
        });
      },
      insertIfAbsentIfOpen: (sessionId, key, value, options = {}) => {
        const checked = valid(value);
        if (!checked.ok) return Promise.resolve(checked);
        return this.run(sessionId, options, async (tx): Promise<Result<InsertedValue<T>>> => {
          await open(tx, sessionId);
          await dropExpired(tx, sessionId, key);
          const inserted = await tx.query(
            `INSERT INTO ${s}.guarded_row (entity, session_id, key, value) VALUES ($1, $2, $3, $4)
             ON CONFLICT (entity, session_id, key) DO NOTHING RETURNING value`,
            [name, sessionId, key, JSON.stringify(checked.value)],
          );
          if (inserted[0]) return ok({ value: read(inserted[0].value), inserted: true });
          const existing = await tx.query(
            `SELECT value FROM ${s}.guarded_row WHERE entity = $1 AND session_id = $2 AND key = $3`,
            [name, sessionId, key],
          );
          if (!existing[0]) throw new Answer(fail("STORE_UNAVAILABLE", "row changed meanwhile"));
          return ok({ value: read(existing[0].value), inserted: false });
        });
      },
      incrementIfOpen: (sessionId, key, options: IncrementOptions) => {
        if (!Number.isFinite(options.expiresAt)) {
          return Promise.resolve(fail("VALIDATION_FAILED", "expiresAt"));
        }
        return this.run(sessionId, options, async (tx) => {
          await open(tx, sessionId);
          const rows = await tx.query(
            `INSERT INTO ${s}.guarded_row (entity, session_id, key, value, expires_at)
             VALUES ($1, $2, $3, '1'::jsonb, $4::timestamptz)
             ON CONFLICT (entity, session_id, key) DO UPDATE SET
               value = CASE
                 WHEN guarded_row.expires_at IS NOT NULL AND guarded_row.expires_at <= now()
                   THEN '1'::jsonb
                 WHEN jsonb_typeof(guarded_row.value) = 'number'
                   THEN to_jsonb((guarded_row.value #>> '{}')::numeric + 1)
                 ELSE NULL END,
               expires_at = EXCLUDED.expires_at
             RETURNING value`,
            [name, sessionId, key, new Date(options.expiresAt).toISOString()],
          );
          const next = rows[0]?.value;
          if (typeof next !== "number")
            throw new Answer(fail("INTERNAL", `${name} is not a counter`));
          const checked = valid(next);
          if (!checked.ok) throw new Answer(checked);
          return ok(next);
        });
      },
      removeIfOpen: (sessionId, key, options = {}) =>
        this.run(sessionId, options, async (tx) => {
          await open(tx, sessionId);
          const rows = await tx.query(
            `DELETE FROM ${s}.guarded_row WHERE entity = $1 AND session_id = $2 AND key = $3
             RETURNING ${LIVE} AS live`,
            [name, sessionId, key],
          );
          return ok({ removed: rows[0]?.live === true });
        }),
      find: (sessionId, key, options = {}) =>
        this.run(sessionId, options, async (tx): Promise<Result<T | undefined>> => {
          const rows = await tx.query(
            `SELECT value FROM ${s}.guarded_row
             WHERE entity = $1 AND session_id = $2 AND key = $3 AND ${LIVE}`,
            [name, sessionId, key],
          );
          return ok(rows[0] ? read(rows[0].value) : undefined);
        }),
      list: (sessionId, options = {}) =>
        this.run(sessionId, options, async (tx) => {
          const rows = await tx.query(
            `SELECT value FROM ${s}.guarded_row
             WHERE entity = $1 AND session_id = $2 AND ${LIVE} ORDER BY seq`,
            [name, sessionId],
          );
          return ok(rows.map((r) => read(r.value)));
        }),
    };
  }

  /** Checks the session ID and the deadline, then runs `work` as one deadline transaction. */
  private async run<R>(
    sessionId: SessionId,
    options: DeadlineOptions,
    work: (tx: PgTx) => Promise<Result<R>>,
  ): Promise<Result<R>> {
    if (!ids.SessionId.safeParse(sessionId).success) return fail("VALIDATION_FAILED", "sessionId");
    const deadlineMs = options.deadlineMs ?? STORE_POLICY.attemptTimeoutMs;
    if (!Number.isInteger(deadlineMs) || deadlineMs <= 0) {
      return fail("VALIDATION_FAILED", "deadlineMs");
    }
    const answered = await inDeadlineTransaction(
      this.pool,
      {
        deadline: Deadline.after(deadlineMs),
        mapError: (error) => (error instanceof Answer ? error.result : undefined),
      },
      work,
    );
    return answered.ok ? answered.value : answered;
  }

  private async lock(tx: PgTx, sessionId: SessionId, mode: "shared" | "exclusive") {
    const fn = mode === "shared" ? "pg_advisory_xact_lock_shared" : "pg_advisory_xact_lock";
    await tx.query(`SELECT ${fn}(hashtextextended($1, 0))`, [`${this.owner}:${sessionId}`]);
  }

  private async closed(tx: PgTx, sessionId: SessionId): Promise<boolean> {
    const rows = await tx.query(
      `SELECT 1 FROM ${this.schema}.closed_session WHERE session_id = $1 AND expires_at > now()`,
      [sessionId],
    );
    return rows.length === 1;
  }

  /** Records the marker, keeping a live marker's first `closedAt`, with the expiry `now` + 24 h. */
  private async upsertMarker(tx: PgTx, sessionId: SessionId, now: number) {
    await tx.query(
      `INSERT INTO ${this.schema}.closed_session (session_id, closed_at, expires_at)
       VALUES ($1, $2::timestamptz, $3::timestamptz)
       ON CONFLICT (session_id) DO UPDATE SET
         closed_at = CASE WHEN closed_session.expires_at > now()
                          THEN closed_session.closed_at ELSE EXCLUDED.closed_at END,
         expires_at = EXCLUDED.expires_at`,
      [sessionId, new Date(now).toISOString(), new Date(now + GUARDED_MARKER_TTL_MS).toISOString()],
    );
  }
}
