import "server-only";
import { Pool, type PoolClient, type PoolConfig } from "pg";
import type { Result } from "@/contracts/types/errors";
import type { AccessLogId, StaffId, StaffSessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { STORE_POLICY } from "@/contracts/server/retry/policies";
import { withRetry } from "@/contracts/server/retry/withRetry";
import type {
  AccessLogEntry,
  LoginState,
  OutboxRow,
  SessionEndReason,
  StaffAccount,
  StaffSession,
} from "@/units/rules-access/model/access";
import { anonymisedPlaceholder } from "@/units/rules-access/model/access";
import {
  logCursor,
  parseLogCursor,
  type AccessStore,
  type AccountPatch,
  type AccountsTx,
  type KeysetPage,
  type RetentionCounts,
} from "@/units/rules-access/store/accessStore";
import { mapStoreError } from "@/units/rules-access/store/errors";
import {
  IDLE_IN_TRANSACTION_MS,
  STATEMENT_TIMEOUT_MS,
  typeParsers,
  type Queryable,
} from "@/units/rules-access/store/pgStore";

/** The advisory-lock key of the accounts lock (BR9.3, BR9.7); distinct from the library's. */
const ACCOUNTS_LOCK_KEY = 7_204_002;
const UNIQUE_VIOLATION = "23505";

type Row = Record<string, unknown>;

const ACCOUNT_COLUMNS =
  "staff_id, display_name, roles, issuer, subject, active, created_at, created_by, deactivated_at, anonymised_at, anonymised_by";
const SESSION_COLUMNS =
  "staff_session_id, token_hash, staff_id, started_at, last_activity_at, expires_at, last_second_factor_at, ended_at, end_reason";
const LOG_COLUMNS =
  "access_log_id, staff_id, at, action, target_type, target_id, outcome, channel, marker";

function toAccount(row: Row): StaffAccount {
  const account: Record<string, unknown> = {
    staffId: row.staff_id,
    displayName: row.display_name,
    roles: row.roles,
    issuer: row.issuer,
    subject: row.subject,
    active: row.active,
    createdAt: row.created_at,
  };
  if (row.created_by) account.createdBy = row.created_by;
  if (row.deactivated_at) account.deactivatedAt = row.deactivated_at;
  if (row.anonymised_at) account.anonymisedAt = row.anonymised_at;
  if (row.anonymised_by) account.anonymisedBy = row.anonymised_by;
  return account as unknown as StaffAccount;
}

function toSession(row: Row): StaffSession {
  const session: Record<string, unknown> = {
    staffSessionId: row.staff_session_id,
    tokenHash: row.token_hash,
    staffId: row.staff_id,
    startedAt: row.started_at,
    lastActivityAt: row.last_activity_at,
    expiresAt: row.expires_at,
  };
  if (row.last_second_factor_at) session.lastSecondFactorAt = row.last_second_factor_at;
  if (row.ended_at) session.endedAt = row.ended_at;
  if (row.end_reason) session.endReason = row.end_reason;
  return session as unknown as StaffSession;
}

function toEntry(row: Row): AccessLogEntry {
  const entry: Record<string, unknown> = {
    accessLogId: row.access_log_id,
    at: row.at,
    action: row.action,
    targetType: row.target_type,
    outcome: row.outcome,
    channel: row.channel,
  };
  if (row.staff_id) entry.staffId = row.staff_id;
  if (row.target_id) entry.targetId = row.target_id;
  if (row.marker) entry.marker = row.marker;
  return entry as unknown as AccessLogEntry;
}

function toLogin(row: Row): LoginState {
  const state: Record<string, unknown> = {
    stateHash: row.state_hash,
    purpose: row.purpose,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  };
  if (row.staff_session_id) state.staffSessionId = row.staff_session_id;
  if (row.used_at) state.usedAt = row.used_at;
  return state as unknown as LoginState;
}

function codeOf(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : "";
}

function constraintOf(error: unknown): string {
  return typeof error === "object" && error !== null && "constraint" in error
    ? String((error as { constraint: unknown }).constraint)
    : "";
}

async function insertEntry(db: Queryable, entry: AccessLogEntry): Promise<void> {
  await db.query(
    `INSERT INTO access_log (${LOG_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      entry.accessLogId,
      entry.staffId ?? null,
      entry.at,
      entry.action,
      entry.targetType,
      entry.targetId ?? null,
      entry.outcome,
      entry.channel,
      entry.marker ?? null,
    ],
  );
  await db.query(
    "INSERT INTO access_log_outbox (access_log_id, entry, created_at) VALUES ($1, $2, $3)",
    [entry.accessLogId, JSON.stringify(entry), entry.at],
  );
}

/** What the PostgreSQL access store is built with. */
export interface PgAccessStoreOptions {
  /** A connection string; the secret store supplies it, never a file (TS-8). */
  readonly connectionString?: string;
  /** Or a ready pool, for tests. */
  readonly pool?: Pool;
  readonly max?: number;
}

/**
 * The PostgreSQL {@link AccessStore} (plan Step 15; TS-1). Every call has the 5 s statement limit and
 * the store retry policy (BR12.2). A log append is one transaction of the entry and its outbox row
 * (BR11.2); retried after a lost answer, it finds its own row by its random ID and counts as written.
 * Account changes run under their own advisory lock, so a check and its write cannot interleave with
 * another's (BR9.3, BR9.7).
 */
export class PgAccessStore implements AccessStore {
  private readonly pool: Pool;
  private readonly ownsPool: boolean;

  constructor(options: PgAccessStoreOptions) {
    if (options.pool) {
      this.pool = options.pool;
      this.ownsPool = false;
    } else {
      const config: PoolConfig = {
        connectionString: options.connectionString,
        max: options.max ?? 10,
        statement_timeout: STATEMENT_TIMEOUT_MS,
        idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_MS,
        connectionTimeoutMillis: STATEMENT_TIMEOUT_MS,
        types: typeParsers,
      };
      this.pool = new Pool(config);
      this.ownsPool = true;
      this.pool.on("error", () => undefined);
    }
  }

  /** One call: retried under the store policy, every failure typed. */
  private call<T>(body: (db: Queryable) => Promise<T>): Promise<Result<T>> {
    return withRetry(STORE_POLICY, async () => {
      try {
        return ok(await body(this.pool));
      } catch (error) {
        const failure = mapStoreError(error);
        log("store.call.failed", { code: failure.error.code });
        return failure;
      }
    });
  }

  /** One transaction: committed when the body succeeds, rolled back otherwise. */
  private async transaction<T>(
    body: (client: PoolClient) => Promise<Result<T>>,
  ): Promise<Result<T>> {
    let client: PoolClient;
    try {
      client = await this.pool.connect();
    } catch (error) {
      const failure = mapStoreError(error);
      log("store.call.failed", { code: failure.error.code });
      return failure;
    }
    let destroy = false;
    try {
      await client.query("BEGIN");
      const result = await body(client);
      await client.query(result.ok ? "COMMIT" : "ROLLBACK");
      return result;
    } catch (error) {
      destroy = true;
      try {
        await client.query("ROLLBACK");
        destroy = false;
      } catch {
        // The connection is broken; it is dropped below.
      }
      throw error;
    } finally {
      client.release(destroy);
    }
  }

  ping(): Promise<Result<void>> {
    return this.call(async (db) => {
      await db.query("SELECT 1");
    });
  }

  getAccount(staffId: StaffId): Promise<Result<StaffAccount | undefined>> {
    return this.call((db) => selectAccount(db, staffId));
  }

  findAccountByIdentity(
    issuer: string,
    subject: string,
  ): Promise<Result<StaffAccount | undefined>> {
    return this.call((db) => selectIdentity(db, issuer, subject));
  }

  listAccounts(input: {
    after?: string;
    limit: number;
  }): Promise<Result<KeysetPage<StaffAccount>>> {
    return this.call(async (db) => {
      const result = await db.query(
        `SELECT ${ACCOUNT_COLUMNS} FROM staff_accounts
          WHERE $1::text IS NULL OR staff_id > $1 ORDER BY staff_id LIMIT $2`,
        [input.after ?? null, input.limit + 1],
      );
      const rows = result.rows.slice(0, input.limit).map(toAccount);
      const next = result.rows.length > input.limit ? rows[rows.length - 1].staffId : undefined;
      return { rows, ...(next ? { next } : {}) };
    });
  }

  async withAccountsLock<T>(body: (tx: AccountsTx) => Promise<Result<T>>): Promise<Result<T>> {
    try {
      return await this.transaction(async (client) => {
        await client.query("SELECT pg_advisory_xact_lock($1)", [ACCOUNTS_LOCK_KEY]);
        return body(new PgAccountsTx(client));
      });
    } catch (error) {
      const failure = mapStoreError(error);
      log("store.call.failed", { code: failure.error.code });
      return failure;
    }
  }

  createSession(session: StaffSession): Promise<Result<void>> {
    return this.call(async (db) => {
      await db.query(
        `INSERT INTO staff_sessions (${SESSION_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, NULL)`,
        [
          session.staffSessionId,
          session.tokenHash,
          session.staffId,
          session.startedAt,
          session.lastActivityAt,
          session.expiresAt,
          session.lastSecondFactorAt ?? null,
        ],
      );
    });
  }

  findSessionByTokenHash(tokenHash: string): Promise<Result<StaffSession | undefined>> {
    return this.call(async (db) => {
      const result = await db.query(
        `SELECT ${SESSION_COLUMNS} FROM staff_sessions WHERE token_hash = $1`,
        [tokenHash],
      );
      return result.rows[0] ? toSession(result.rows[0]) : undefined;
    });
  }

  getSession(staffSessionId: StaffSessionId): Promise<Result<StaffSession | undefined>> {
    return this.call(async (db) => {
      const result = await db.query(
        `SELECT ${SESSION_COLUMNS} FROM staff_sessions WHERE staff_session_id = $1`,
        [staffSessionId],
      );
      return result.rows[0] ? toSession(result.rows[0]) : undefined;
    });
  }

  touchSession(staffSessionId: StaffSessionId, at: string): Promise<Result<void>> {
    return this.call(async (db) => {
      await db.query(
        `UPDATE staff_sessions SET last_activity_at = GREATEST(last_activity_at, $2::timestamptz)
          WHERE staff_session_id = $1 AND ended_at IS NULL`,
        [staffSessionId, at],
      );
    });
  }

  setSecondFactor(staffSessionId: StaffSessionId, at: string): Promise<Result<void>> {
    return this.call(async (db) => {
      await db.query(
        `UPDATE staff_sessions SET last_second_factor_at = $2
          WHERE staff_session_id = $1 AND ended_at IS NULL`,
        [staffSessionId, at],
      );
    });
  }

  endSession(
    staffSessionId: StaffSessionId,
    reason: SessionEndReason,
    at: string,
  ): Promise<Result<boolean>> {
    return this.call(async (db) => {
      const result = await db.query(
        `UPDATE staff_sessions SET ended_at = $2, end_reason = $3
          WHERE staff_session_id = $1 AND ended_at IS NULL`,
        [staffSessionId, at, reason],
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  saveLoginState(state: LoginState): Promise<Result<void>> {
    return this.call(async (db) => {
      await db.query(
        `INSERT INTO login_states (state_hash, purpose, staff_session_id, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          state.stateHash,
          state.purpose,
          state.staffSessionId ?? null,
          state.createdAt,
          state.expiresAt,
        ],
      );
    });
  }

  takeLoginState(stateHash: string, at: string): Promise<Result<LoginState | undefined>> {
    // One statement: a second use, even at the same moment, finds no unused row (NFR7.14).
    return this.call(async (db) => {
      const result = await db.query(
        `UPDATE login_states SET used_at = $2
          WHERE state_hash = $1 AND used_at IS NULL AND expires_at > $2::timestamptz
          RETURNING state_hash, purpose, staff_session_id, created_at, expires_at, used_at`,
        [stateHash, at],
      );
      return result.rows[0] ? toLogin(result.rows[0]) : undefined;
    });
  }

  appendLog(entry: AccessLogEntry): Promise<Result<void>> {
    return withRetry(STORE_POLICY, async () => {
      try {
        return await this.transaction(async (client) => {
          await insertEntry(client, entry);
          return ok(undefined);
        });
      } catch (error) {
        // A retry after a lost commit answer meets its own row: the entry is written.
        if (codeOf(error) === UNIQUE_VIOLATION && constraintOf(error) === "access_log_pkey") {
          const found = await this.pool
            .query("SELECT 1 FROM access_log_outbox WHERE access_log_id = $1", [entry.accessLogId])
            .catch(() => undefined);
          if (found && found.rowCount === 1) return ok(undefined);
        }
        const failure = mapStoreError(error);
        log("accesslog.write.failed", { code: failure.error.code });
        return failure;
      }
    });
  }

  readLog(input: { after?: string; limit: number }): Promise<Result<KeysetPage<AccessLogEntry>>> {
    const cursor = input.after === undefined ? undefined : parseLogCursor(input.after);
    if (input.after !== undefined && !cursor)
      return Promise.resolve(fail("VALIDATION_FAILED", "after"));
    return this.call(async (db) => {
      const result = await db.query(
        `SELECT ${LOG_COLUMNS} FROM access_log
          WHERE $1::timestamptz IS NULL OR (at, access_log_id) < ($1::timestamptz, $2::text)
          ORDER BY at DESC, access_log_id DESC LIMIT $3`,
        [cursor?.at ?? null, cursor?.accessLogId ?? null, input.limit + 1],
      );
      const rows = result.rows.slice(0, input.limit).map(toEntry);
      const next = result.rows.length > input.limit ? logCursor(rows[rows.length - 1]) : undefined;
      return { rows, ...(next ? { next } : {}) };
    });
  }

  pendingOutbox(limit: number): Promise<Result<readonly OutboxRow[]>> {
    return this.call(async (db) => {
      const result = await db.query(
        `SELECT entry FROM access_log_outbox WHERE sent_at IS NULL
          ORDER BY created_at, access_log_id LIMIT $1`,
        [limit],
      );
      return result.rows.map((row) => ({ entry: row.entry as AccessLogEntry }));
    });
  }

  markSent(ids: readonly AccessLogId[], at: string): Promise<Result<number>> {
    if (ids.length === 0) return Promise.resolve(ok(0));
    return this.call(async (db) => {
      const result = await db.query(
        `UPDATE access_log_outbox SET sent_at = $2
          WHERE access_log_id = ANY($1::text[]) AND sent_at IS NULL`,
        [ids, at],
      );
      return result.rowCount ?? 0;
    });
  }

  oldestUnsentAgeMs(at: string): Promise<Result<number>> {
    return this.call(async (db) => {
      const result = await db.query(
        "SELECT min(created_at) AS oldest FROM access_log_outbox WHERE sent_at IS NULL",
      );
      const oldest = result.rows[0]?.oldest as string | null | undefined;
      return oldest ? Math.max(0, Date.parse(at) - Date.parse(oldest)) : 0;
    });
  }

  runRetention(): Promise<Result<RetentionCounts>> {
    return this.call(async (db) => {
      const result = await db.query("SELECT * FROM access_log_retention()");
      const row = result.rows[0] ?? {};
      return {
        logRows: Number(row.log_rows ?? 0),
        outboxRows: Number(row.outbox_rows ?? 0),
        loginRows: Number(row.login_rows ?? 0),
        counterRows: Number(row.counter_rows ?? 0),
      };
    });
  }

  hit(counterKey: string, windowStart: string): Promise<Result<number>> {
    // One indexed row per key and window, updated in one statement (security-design.md section 6).
    return this.call(async (db) => {
      const result = await db.query(
        `INSERT INTO rate_counters (counter_key, window_start, count) VALUES ($1, $2, 1)
         ON CONFLICT (counter_key, window_start) DO UPDATE SET count = rate_counters.count + 1
         RETURNING count`,
        [counterKey, windowStart],
      );
      return result.rows[0].count as number;
    });
  }

  async close(): Promise<void> {
    if (this.ownsPool) await this.pool.end();
  }
}

async function selectAccount(db: Queryable, staffId: string): Promise<StaffAccount | undefined> {
  const result = await db.query(
    `SELECT ${ACCOUNT_COLUMNS} FROM staff_accounts WHERE staff_id = $1`,
    [staffId],
  );
  return result.rows[0] ? toAccount(result.rows[0]) : undefined;
}

async function selectIdentity(
  db: Queryable,
  issuer: string,
  subject: string,
): Promise<StaffAccount | undefined> {
  const result = await db.query(
    `SELECT ${ACCOUNT_COLUMNS} FROM staff_accounts WHERE issuer = $1 AND subject = $2`,
    [issuer, subject],
  );
  return result.rows[0] ? toAccount(result.rows[0]) : undefined;
}

/** The writes of one account transaction (see {@link AccountsTx}). A thrown fault rolls it back. */
class PgAccountsTx implements AccountsTx {
  constructor(private readonly client: PoolClient) {}

  private async run<T>(body: () => Promise<T>): Promise<Result<T>> {
    try {
      return ok(await body());
    } catch (error) {
      // The transaction is aborted either way; a failed Result rolls it back (BR9.5).
      if (codeOf(error) === UNIQUE_VIOLATION && constraintOf(error) === "staff_accounts_identity")
        return fail("VALIDATION_FAILED", "subject");
      throw error;
    }
  }

  countAccounts() {
    return this.run(async () => {
      const r = await this.client.query("SELECT count(*)::int AS n FROM staff_accounts");
      return r.rows[0].n as number;
    });
  }
  getAccount(staffId: StaffId) {
    return this.run(() => selectAccount(this.client, staffId));
  }
  findAccountByIdentity(issuer: string, subject: string) {
    return this.run(() => selectIdentity(this.client, issuer, subject));
  }
  countActiveOps(except?: StaffId) {
    return this.run(async () => {
      const r = await this.client.query(
        `SELECT count(*)::int AS n FROM staff_accounts
          WHERE active AND 'ops' = ANY(roles) AND ($1::text IS NULL OR staff_id <> $1)`,
        [except ?? null],
      );
      return r.rows[0].n as number;
    });
  }
  insertAccount(account: StaffAccount) {
    return this.run(async () => {
      await this.client.query(
        `INSERT INTO staff_accounts (${ACCOUNT_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          account.staffId,
          account.displayName,
          account.roles,
          account.issuer,
          account.subject,
          account.active,
          account.createdAt,
          account.createdBy ?? null,
          account.deactivatedAt ?? null,
          account.anonymisedAt ?? null,
          account.anonymisedBy ?? null,
        ],
      );
    });
  }
  async updateAccount(staffId: StaffId, patch: AccountPatch): Promise<Result<void>> {
    const sets: string[] = [];
    const values: unknown[] = [staffId];
    const add = (column: string, value: unknown) => {
      values.push(value);
      sets.push(`${column} = $${values.length}`);
    };
    if (patch.roles) add("roles", [...patch.roles]);
    if (patch.subject !== undefined) add("subject", patch.subject);
    if (patch.active === true) {
      add("active", true);
      add("deactivated_at", null);
    } else if (patch.active === false) {
      add("active", false);
      add("deactivated_at", patch.deactivatedAt ?? null);
    }
    if (patch.anonymise) {
      add("display_name", anonymisedPlaceholder(staffId));
      add("subject", anonymisedPlaceholder(staffId));
      add("anonymised_at", patch.anonymise.at);
      add("anonymised_by", patch.anonymise.by);
    }
    if (sets.length === 0) return ok(undefined);
    const result = await this.run(() =>
      this.client.query(`UPDATE staff_accounts SET ${sets.join(", ")} WHERE staff_id = $1`, values),
    );
    if (!result.ok) return result;
    return (result.value.rowCount ?? 0) === 1 ? ok(undefined) : fail("NOT_FOUND", "accountId");
  }
  endSessionsOf(staffId: StaffId, reason: SessionEndReason, at: string) {
    return this.run(async () => {
      const r = await this.client.query(
        `UPDATE staff_sessions SET ended_at = $2, end_reason = $3
          WHERE staff_id = $1 AND ended_at IS NULL`,
        [staffId, at, reason],
      );
      return r.rowCount ?? 0;
    });
  }
  appendLog(entry: AccessLogEntry) {
    return this.run(() => insertEntry(this.client, entry));
  }
}
