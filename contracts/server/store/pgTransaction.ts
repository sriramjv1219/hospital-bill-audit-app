import "server-only";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import { Deadline } from "@/contracts/server/deadline";
import { fail, ok } from "@/contracts/server/errors/result";
import { log, logFault } from "@/contracts/server/log/logger";
import type { RetryPolicy } from "@/contracts/server/retry/policies";

/*
 * The deadline wrapper for PostgreSQL calls (session-privacy reliability-design section 2, R-05;
 * security-design section 3; code-generation Steps 11 and 12). Shared by session-privacy's store and
 * the PostgreSQL `GuardedSessionStore`, so both cancel work on the server at the caller's deadline:
 *
 * 1. `BEGIN`;
 * 2. before each statement, `SELECT set_config('statement_timeout', $1, true)` with the time left,
 *    a validated whole number of milliseconds sent as text (`SET LOCAL` takes no bound parameter);
 *    on PostgreSQL 17 or later `transaction_timeout` is set the same way once;
 * 3. the statements, as unnamed statements with bound parameters only;
 * 4. a deadline check before `COMMIT`: past the deadline the transaction is rolled back and the call
 *    answers `STORE_UNAVAILABLE`, so a call past its deadline is never applied.
 *
 * No session-scoped feature is used (no session `SET`, no session advisory lock, no LISTEN or NOTIFY,
 * no temporary table), so the wrapper works through a transaction-mode pooler (R-17). No statement
 * text, parameter or row is ever logged or put in an error reason.
 */

/** The part of a `pg` client the wrapper uses: `query(text, values)`, never a named statement. */
export interface PgQueryable {
  query(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: unknown[]; rowCount: number | null }>;
}

/** A client taken from a pool, released after the transaction. */
export interface PgClientLike extends PgQueryable {
  release(error?: Error | boolean): void;
  /**
   * A `pg` client's error events. While checked out, a client has no pool listener, so a server
   * that ends the connection mid-transaction (for example on `transaction_timeout`, SQLSTATE 25P04)
   * would raise an unhandled error; the wrapper listens for the life of the call.
   */
  on?(event: "error", listener: (error: Error) => void): unknown;
  removeListener?(event: "error", listener: (error: Error) => void): unknown;
}

/** The part of a `pg` pool the wrapper uses. */
export interface PgPoolLike {
  connect(): Promise<PgClientLike>;
}

/** One statement inside the transaction, with the time left set before it. */
export interface PgTx {
  query<R = Record<string, unknown>>(text: string, values?: readonly unknown[]): Promise<R[]>;
  /** The rows changed by the last statement. */
  readonly lastRowCount: number;
}

/** How one call runs. */
export interface PgCallOptions {
  /** The caller's deadline; a call without one gets `defaultLimitMs`. */
  readonly deadline?: Deadline;
  /** The limit of a call without a deadline: the roles' own 5 s statement timeout. */
  readonly defaultLimitMs?: number;
  /**
   * Maps an error the database raised for this call to an answer (for example a foreign-key
   * violation to `SESSION_INVALID`); `undefined` leaves the standard mapping.
   */
  readonly mapError?: (error: unknown) => Result<never> | undefined;
}

/** The roles' own statement timeout, kept as the backstop (security-design section 2). */
export const DEFAULT_CALL_LIMIT_MS = 5_000;

/** The server version from which `transaction_timeout` exists. */
const TRANSACTION_TIMEOUT_FROM = 170_000;

const serverVersions = new WeakMap<object, Promise<number>>();

/** The SQLSTATE of a database error, if any. */
export function sqlStateOf(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * True for errors that mean the store could not answer in time or at all: a cancelled statement, a
 * lock or idle timeout, a connection failure, or no connection within the pool's wait.
 */
export function isUnavailable(error: unknown): boolean {
  const state = sqlStateOf(error);
  // Only a five-character SQLSTATE is read as one. A Node network error carries its own `code`
  // (`ECONNREFUSED`, `ETIMEDOUT`), which falls through to the message check below, so a stopped
  // server answers STORE_UNAVAILABLE rather than INTERNAL (session-privacy Step 31; BR10.1).
  if (state !== undefined && /^[0-9A-Z]{5}$/.test(state)) {
    return (
      state === "57014" || // query_canceled (statement_timeout, transaction_timeout)
      state === "55P03" || // lock_not_available (lock_timeout)
      state === "25P03" || // idle_in_transaction_session_timeout
      state === "25P04" || // transaction_timeout (the server ends the connection)
      state.startsWith("08") || // connection exceptions
      state === "57P01" || // admin shutdown
      state === "57P03" || // cannot connect now
      state === "53300" // too many connections
    );
  }
  // Read as a field, not through `instanceof Error`: a socket error can come from another realm
  // (the Jest environment), where `instanceof` is false although the error is a real one.
  const raw = (error as { message?: unknown } | null)?.message;
  const message = typeof raw === "string" ? raw : "";
  return /timeout|ECONNREFUSED|ECONNRESET|Connection terminated|connect/i.test(message);
}

/** The time left as the text `set_config` takes: a whole number of milliseconds from 1. */
function limitText(ms: number): string {
  const whole = Math.max(1, Math.floor(ms));
  if (!Number.isSafeInteger(whole)) throw new RangeError("the time left is not a whole number");
  return String(whole);
}

async function serverVersion(pool: PgPoolLike, client: PgQueryable): Promise<number> {
  let known = serverVersions.get(pool);
  if (!known) {
    known = client
      .query("SELECT current_setting('server_version_num')::integer AS v")
      .then((r) => Number((r.rows[0] as { v?: unknown } | undefined)?.v ?? 0));
    serverVersions.set(pool, known);
    known.catch(() => serverVersions.delete(pool));
  }
  return known;
}

const failWith = (code: ErrorCode, reason: string) => fail(code, reason);

/**
 * Runs `work` in one explicit transaction under the deadline (see the file comment). Answers
 * `work`'s value, or `STORE_UNAVAILABLE` when the store could not answer in time, or `INTERNAL` for
 * any other fault (logged without its message).
 */
export async function inDeadlineTransaction<T>(
  pool: PgPoolLike,
  options: PgCallOptions,
  work: (tx: PgTx) => Promise<T>,
): Promise<Result<T>> {
  return (await attemptTransaction(pool, options, work)).result;
}

/** One transaction attempt, and whether its failure came at or after `COMMIT` was sent. */
interface Attempted<T> {
  readonly result: Result<T>;
  /**
   * True when the failure came from `COMMIT` itself: the server may have applied the
   * transaction although the answer was lost. Any earlier failure was rolled back.
   */
  readonly commitUnknown: boolean;
}

/** What a retried call runs with (session-privacy NFR3.2; reliability-design section 2). */
export interface PgRetryOptions extends PgCallOptions {
  /** The retry policy: `STORE_POLICY` for the session store. */
  readonly policy: RetryPolicy;
  /**
   * True when repeating `work` after a `COMMIT` whose outcome is unknown cannot count twice and
   * answers what the rows now hold (a read, or a write of fixed values). False for counters, attempt
   * counts, claims and other once-only writes: they are retried only after a failure that is known
   * to have been rolled back, so a repeat never applies them twice (review-01 R-03).
   */
  readonly repeatSafe: boolean;
  /** The wait before a retry; a real timer by default (tests inject one). */
  readonly sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs `work` as one deadline transaction under `options.policy` (session-privacy NFR3.2;
 * reliability-design section 2; code-generation review-01 R-03):
 *
 * - each attempt gets the smaller of the policy's limit (5 s for `STORE_POLICY`) and the time left
 *   of the caller's deadline, so `statement_timeout` is never set above 5 s for one attempt;
 * - a failure whose code the policy retries (`STORE_UNAVAILABLE`: a pool wait, a dropped
 *   connection, a cancelled statement) is tried again after the policy's wait (100, 200, 400 ms),
 *   only when that wait plus a full attempt still fit in the time left, so no retry runs past the
 *   caller's deadline; without one, the attempts are bounded by the policy alone;
 * - a failure at `COMMIT` is retried only when `repeatSafe`, because the first attempt may have
 *   been applied;
 * - when nothing more is tried the last failure answers with the policy's final code.
 *
 * Each failed attempt logs `retry.attempt-failed` with its code and count, never a value.
 */
export async function inRetriedDeadlineTransaction<T>(
  pool: PgPoolLike,
  options: PgRetryOptions,
  work: (tx: PgTx) => Promise<T>,
): Promise<Result<T>> {
  const { policy } = options;
  const sleep = options.sleep ?? realSleep;
  const overall =
    options.deadline ??
    Deadline.after(
      policy.attemptTimeoutMs * (policy.retries + 1) +
        policy.backoffMs.reduce((sum, wait) => sum + wait, 0),
    );
  let last: Result<T> | undefined;
  for (let index = 0; index <= policy.retries; index += 1) {
    if (index > 0) {
      const wait = policy.backoffMs[index - 1] ?? 0;
      if (wait + policy.attemptTimeoutMs > overall.msLeft()) break;
      await sleep(wait);
    }
    if (overall.expired()) break;
    const attempt = await attemptTransaction(
      pool,
      { ...options, deadline: overall.cappedTo(policy.attemptTimeoutMs) },
      work,
    );
    if (attempt.result.ok) return attempt.result;
    last = attempt.result;
    log("retry.attempt-failed", {
      step: policy.name,
      code: attempt.result.error.code,
      count: index + 1,
    });
    if (!policy.retryOn.includes(attempt.result.error.code)) return attempt.result;
    if (attempt.commitUnknown && !options.repeatSafe) return attempt.result;
  }
  const reason = last && !last.ok ? last.error.reason : "the deadline left no time for an attempt";
  return failWith(policy.finalCode ?? policy.timeoutCode, reason);
}

async function attemptTransaction<T>(
  pool: PgPoolLike,
  options: PgCallOptions,
  work: (tx: PgTx) => Promise<T>,
): Promise<Attempted<T>> {
  let committing = false;
  const result = await transactionOnce(pool, options, work, () => {
    committing = true;
  });
  return { result, commitUnknown: !result.ok && committing };
}

async function transactionOnce<T>(
  pool: PgPoolLike,
  options: PgCallOptions,
  work: (tx: PgTx) => Promise<T>,
  onCommit: () => void,
): Promise<Result<T>> {
  const deadline =
    options.deadline ?? Deadline.after(options.defaultLimitMs ?? DEFAULT_CALL_LIMIT_MS);
  if (deadline.expired()) return failWith("STORE_UNAVAILABLE", "the deadline has passed");
  let client: PgClientLike;
  try {
    client = await pool.connect();
  } catch (error) {
    if (isUnavailable(error)) return failWith("STORE_UNAVAILABLE", "no store connection");
    logFault("unit.fault", error, { step: "store-call" });
    return failWith("INTERNAL", "store connection failed");
  }
  let broken = false;
  let begun = false;
  // The connection ended under the call: the client is destroyed on release, never reused.
  const onClientError = () => {
    broken = true;
  };
  client.on?.("error", onClientError);
  try {
    await client.query("BEGIN");
    begun = true;
    if ((await serverVersion(pool, client)) >= TRANSACTION_TIMEOUT_FROM) {
      await client.query("SELECT set_config('transaction_timeout', $1, true)", [
        limitText(deadline.msLeft()),
      ]);
    }
    let lastRowCount = 0;
    const tx: PgTx = {
      async query<R>(text: string, values: readonly unknown[] = []) {
        if (deadline.expired()) throw new DeadlinePassed();
        await client.query("SELECT set_config('statement_timeout', $1, true)", [
          limitText(deadline.msLeft()),
        ]);
        const result = await client.query(text, values);
        lastRowCount = result.rowCount ?? 0;
        return result.rows as R[];
      },
      get lastRowCount() {
        return lastRowCount;
      },
    };
    const value = await work(tx);
    if (deadline.expired()) {
      await client.query("ROLLBACK");
      return failWith("STORE_UNAVAILABLE", "the deadline passed before commit");
    }
    onCommit();
    await client.query("COMMIT");
    return ok(value);
  } catch (error) {
    if (begun) {
      try {
        await client.query("ROLLBACK");
      } catch {
        broken = true;
      }
    }
    if (error instanceof DeadlinePassed) {
      return failWith("STORE_UNAVAILABLE", "the deadline passed between statements");
    }
    const mapped = options.mapError?.(error);
    if (mapped) return mapped;
    if (isUnavailable(error)) {
      broken =
        broken || sqlStateOf(error)?.startsWith("08") === true || sqlStateOf(error) === "25P04";
      return failWith("STORE_UNAVAILABLE", "the store did not answer in time");
    }
    logFault("unit.fault", error, { step: "store-call" });
    return failWith("INTERNAL", "store call failed");
  } finally {
    client.removeListener?.("error", onClientError);
    client.release(broken);
  }
}

/** Thrown inside the transaction when the deadline passes between two statements. */
class DeadlinePassed extends Error {}
