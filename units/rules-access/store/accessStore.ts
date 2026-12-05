import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { AccessLogId, StaffId, StaffSessionId } from "@/contracts/types/ids";
import type {
  AccessLogEntry,
  LoginState,
  OutboxRow,
  Role,
  SessionEndReason,
  StaffAccount,
  StaffSession,
} from "@/units/rules-access/model/access";

/** One page of a keyset list: rows and the cursor of the next page, when there is one. */
export interface KeysetPage<T> {
  readonly rows: readonly T[];
  readonly next?: string;
}

/** What may change on an account; who made it and when never change (BR9.6). */
export interface AccountPatch {
  readonly roles?: readonly Role[];
  /** `false` with `deactivatedAt`; `true` clears it (BR9.6). */
  readonly active?: boolean;
  readonly deactivatedAt?: string;
  /** Recovery only (BR9.9): the new identity subject. */
  readonly subject?: string;
  /**
   * Anonymising (NFR8.3): the display name and subject become the placeholder `former-<staff ID>`,
   * with when and by whom. Only an inactive account is anonymised, and it never changes again.
   */
  readonly anonymise?: { readonly at: string; readonly by: StaffId };
}

/** What the daily retention run removed (NFR7.8; security-design.md section 5). */
export interface RetentionCounts {
  readonly logRows: number;
  readonly outboxRows: number;
  readonly loginRows: number;
  readonly counterRows: number;
}

/**
 * The writes of one account transaction, under the accounts lock (BR9.3, BR9.4, BR9.7): the check
 * ("no account exists", "another active ops account remains") and the write happen in the same
 * transaction, so two runs at once cannot both pass the check. A failed body rolls everything back,
 * the log entry included.
 */
export interface AccountsTx {
  countAccounts(): Promise<Result<number>>;
  getAccount(staffId: StaffId): Promise<Result<StaffAccount | undefined>>;
  findAccountByIdentity(issuer: string, subject: string): Promise<Result<StaffAccount | undefined>>;
  /** Active accounts holding ops, other than `except` when given (BR9.7). */
  countActiveOps(except?: StaffId): Promise<Result<number>>;
  insertAccount(account: StaffAccount): Promise<Result<void>>;
  updateAccount(staffId: StaffId, patch: AccountPatch): Promise<Result<void>>;
  /** Ends every open session of the account; answers how many were ended (BR9.6, BR9.9). */
  endSessionsOf(staffId: StaffId, reason: SessionEndReason, at: string): Promise<Result<number>>;
  /** The entry and its outbox row, in this transaction (BR11.2). */
  appendLog(entry: AccessLogEntry): Promise<Result<void>>;
}

/**
 * The store of internal access (plan Step 15): staff accounts, sessions by token hash, single-use
 * login states, the append-only access log with its outbox, and the rate-limit counters. Two
 * implementations meet the same contract: PostgreSQL (`pgAccessStore.ts`) and in memory for unit
 * tests (`memoryAccessStore.ts`). Every failure is a typed `Result`; no raw driver error leaves it.
 */
export interface AccessStore {
  ping(): Promise<Result<void>>;

  // Accounts (BR9.3 to BR9.7).
  getAccount(staffId: StaffId): Promise<Result<StaffAccount | undefined>>;
  findAccountByIdentity(issuer: string, subject: string): Promise<Result<StaffAccount | undefined>>;
  /** Accounts by staff ID, a keyset page of at most `limit` rows after the cursor `after`. */
  listAccounts(input: { after?: string; limit: number }): Promise<Result<KeysetPage<StaffAccount>>>;
  withAccountsLock<T>(body: (tx: AccountsTx) => Promise<Result<T>>): Promise<Result<T>>;

  // Sessions (BR9.2; NFR7.4, NFR7.5).
  createSession(session: StaffSession): Promise<Result<void>>;
  findSessionByTokenHash(tokenHash: string): Promise<Result<StaffSession | undefined>>;
  getSession(staffSessionId: StaffSessionId): Promise<Result<StaffSession | undefined>>;
  /** Moves the last-activity time of an open session; an ended one is left as it is. */
  touchSession(staffSessionId: StaffSessionId, at: string): Promise<Result<void>>;
  /** Records a fresh second factor on an open session (step-up; NFR7.5). */
  setSecondFactor(staffSessionId: StaffSessionId, at: string): Promise<Result<void>>;
  /** Ends an open session; answers `false` when it had already ended (BR9.2). */
  endSession(
    staffSessionId: StaffSessionId,
    reason: SessionEndReason,
    at: string,
  ): Promise<Result<boolean>>;

  // Login states (NFR7.14).
  saveLoginState(state: LoginState): Promise<Result<void>>;
  /** Uses the state once, atomically: answers it only when it was unused and unexpired at `at`. */
  takeLoginState(stateHash: string, at: string): Promise<Result<LoginState | undefined>>;

  // The access log (BR11.1 to BR11.7; NFR7.8).
  /** Writes the entry and its outbox row in one transaction: both or neither (BR11.2). */
  appendLog(entry: AccessLogEntry): Promise<Result<void>>;
  /** Newest first, a keyset page by time and ID. */
  readLog(input: { after?: string; limit: number }): Promise<Result<KeysetPage<AccessLogEntry>>>;
  /** Unsent audit copies, oldest first. */
  pendingOutbox(limit: number): Promise<Result<readonly OutboxRow[]>>;
  /** Marks copies sent; one already sent is left alone. Answers how many were marked. */
  markSent(ids: readonly AccessLogId[], at: string): Promise<Result<number>>;
  /** The age in milliseconds of the oldest unsent copy at `at`, or 0 when none is waiting. */
  oldestUnsentAgeMs(at: string): Promise<Result<number>>;
  /** Runs the narrow retention function (worker role only). */
  runRetention(): Promise<Result<RetentionCounts>>;

  // Rate-limit counters (NFR7.11).
  /** Adds one to the counter of `counterKey` in the window starting at `windowStart`; answers the new count. */
  hit(counterKey: string, windowStart: string): Promise<Result<number>>;

  close(): Promise<void>;
}

/** The longest an access-log entry is kept (NFR7.8). */
export const ACCESS_LOG_RETENTION_DAYS = 180;

/** The keyset cursor of the access log: the entry's time and ID (performance design 4). */
export function logCursor(entry: Pick<AccessLogEntry, "at" | "accessLogId">): string {
  return `${entry.at}~${entry.accessLogId}`;
}

const LOG_CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)~(alg_[A-Za-z0-9_-]{22})$/;

/** Reads a log cursor; `undefined` when it is not one (the caller answers VALIDATION_FAILED). */
export function parseLogCursor(cursor: string): { at: string; accessLogId: string } | undefined {
  const match = LOG_CURSOR.exec(cursor);
  return match ? { at: match[1], accessLogId: match[2] } : undefined;
}

/** The staff ID cursor of the account list. */
export const ACCOUNT_CURSOR = /^stf_[A-Za-z0-9_-]{22}$/;
