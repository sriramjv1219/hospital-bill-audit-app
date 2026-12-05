import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { AccessLogId, StaffId, StaffSessionId } from "@/contracts/types/ids";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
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
  ACCESS_LOG_RETENTION_DAYS,
  logCursor,
  parseLogCursor,
  type AccessStore,
  type AccountPatch,
  type AccountsTx,
  type KeysetPage,
  type RetentionCounts,
} from "@/units/rules-access/store/accessStore";

interface State {
  accounts: Map<string, StaffAccount>;
  sessions: Map<string, StaffSession>;
  log: AccessLogEntry[];
  outbox: Map<string, { entry: AccessLogEntry; createdAt: string; sentAt?: string }>;
  logins: Map<string, LoginState>;
  counters: Map<string, number>;
}

const clone = <T>(value: T): T => structuredClone(value);
const DAY_MS = 86_400_000;

function empty(): State {
  return {
    accounts: new Map(),
    sessions: new Map(),
    log: [],
    outbox: new Map(),
    logins: new Map(),
    counters: new Map(),
  };
}

function byNewest(a: AccessLogEntry, b: AccessLogEntry): number {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1;
  return a.accessLogId < b.accessLogId ? 1 : a.accessLogId > b.accessLogId ? -1 : 0;
}

/**
 * An in-memory {@link AccessStore} for unit tests (plan Step 15). It keeps the database's rules: an
 * account is never deleted and keeps who made it; identity is unique; an ended session never changes;
 * a login state is used once; the log is append-only and written with its outbox row; retention
 * removes only what the retention function would.
 */
export class InMemoryAccessStore implements AccessStore {
  private state: State = empty();
  private tail: Promise<unknown> = Promise.resolve();
  /** Set by tests to make every call fail like a store that is down. */
  down = false;
  /** Set by tests: the next log append fails after the entry and before its outbox row. */
  failBetweenLogAndOutbox = false;

  constructor(private readonly now: () => Date = () => new Date()) {}

  private unavailable<T>(): Result<T> | undefined {
    return this.down ? fail("STORE_UNAVAILABLE", "store is not answering") : undefined;
  }

  async ping(): Promise<Result<void>> {
    return this.unavailable<void>() ?? okVoid();
  }

  async getAccount(staffId: StaffId): Promise<Result<StaffAccount | undefined>> {
    const down = this.unavailable<StaffAccount | undefined>();
    if (down) return down;
    const account = this.state.accounts.get(staffId);
    return ok(account ? clone(account) : undefined);
  }

  async findAccountByIdentity(
    issuer: string,
    subject: string,
  ): Promise<Result<StaffAccount | undefined>> {
    const down = this.unavailable<StaffAccount | undefined>();
    if (down) return down;
    return ok(findIdentity(this.state, issuer, subject));
  }

  async listAccounts(input: {
    after?: string;
    limit: number;
  }): Promise<Result<KeysetPage<StaffAccount>>> {
    const down = this.unavailable<KeysetPage<StaffAccount>>();
    if (down) return down;
    const all = [...this.state.accounts.values()]
      .filter((a) => input.after === undefined || a.staffId > input.after)
      .sort((a, b) => (a.staffId < b.staffId ? -1 : 1));
    const rows = all.slice(0, input.limit).map(clone);
    const next = all.length > input.limit ? rows[rows.length - 1].staffId : undefined;
    return ok({ rows, ...(next ? { next } : {}) });
  }

  async withAccountsLock<T>(body: (tx: AccountsTx) => Promise<Result<T>>): Promise<Result<T>> {
    const down = this.unavailable<T>();
    if (down) return down;
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => (release = resolve));
    await previous;
    const draft = clone(this.state);
    try {
      const result = await body(new MemoryAccountsTx(draft, this));
      if (result.ok) this.state = draft;
      return result;
    } finally {
      release();
    }
  }

  async createSession(session: StaffSession): Promise<Result<void>> {
    const down = this.unavailable<void>();
    if (down) return down;
    if (!this.state.accounts.has(session.staffId))
      return fail("INTERNAL", "session for an unknown account");
    for (const s of this.state.sessions.values())
      if (s.tokenHash === session.tokenHash) return fail("INTERNAL", "token hash already used");
    if (this.state.sessions.has(session.staffSessionId))
      return fail("INTERNAL", "session already exists");
    this.state.sessions.set(session.staffSessionId, clone(session));
    return okVoid();
  }

  async findSessionByTokenHash(tokenHash: string): Promise<Result<StaffSession | undefined>> {
    const down = this.unavailable<StaffSession | undefined>();
    if (down) return down;
    for (const s of this.state.sessions.values())
      if (s.tokenHash === tokenHash) return ok(clone(s));
    return ok(undefined);
  }

  async getSession(staffSessionId: StaffSessionId): Promise<Result<StaffSession | undefined>> {
    const down = this.unavailable<StaffSession | undefined>();
    if (down) return down;
    const session = this.state.sessions.get(staffSessionId);
    return ok(session ? clone(session) : undefined);
  }

  async touchSession(staffSessionId: StaffSessionId, at: string): Promise<Result<void>> {
    const down = this.unavailable<void>();
    if (down) return down;
    const s = this.state.sessions.get(staffSessionId);
    if (s && !s.endedAt) s.lastActivityAt = at;
    return okVoid();
  }

  async setSecondFactor(staffSessionId: StaffSessionId, at: string): Promise<Result<void>> {
    const down = this.unavailable<void>();
    if (down) return down;
    const s = this.state.sessions.get(staffSessionId);
    if (s && !s.endedAt) s.lastSecondFactorAt = at;
    return okVoid();
  }

  async endSession(
    staffSessionId: StaffSessionId,
    reason: SessionEndReason,
    at: string,
  ): Promise<Result<boolean>> {
    const down = this.unavailable<boolean>();
    if (down) return down;
    const s = this.state.sessions.get(staffSessionId);
    if (!s || s.endedAt) return ok(false);
    s.endedAt = at;
    s.endReason = reason;
    return ok(true);
  }

  async saveLoginState(state: LoginState): Promise<Result<void>> {
    const down = this.unavailable<void>();
    if (down) return down;
    if (this.state.logins.has(state.stateHash)) return fail("INTERNAL", "state already exists");
    this.state.logins.set(state.stateHash, clone(state));
    return okVoid();
  }

  async takeLoginState(stateHash: string, at: string): Promise<Result<LoginState | undefined>> {
    const down = this.unavailable<LoginState | undefined>();
    if (down) return down;
    const state = this.state.logins.get(stateHash);
    if (!state || state.usedAt || state.expiresAt <= at) return ok(undefined);
    state.usedAt = at;
    return ok(clone(state));
  }

  async appendLog(entry: AccessLogEntry): Promise<Result<void>> {
    const down = this.unavailable<void>();
    if (down) return down;
    return appendTo(this.state, entry, this);
  }

  /** Test hook used by {@link appendTo}: answers whether the injected fault fires now. */
  takeInjectedFault(): boolean {
    const fire = this.failBetweenLogAndOutbox;
    this.failBetweenLogAndOutbox = false;
    return fire;
  }

  async readLog(input: {
    after?: string;
    limit: number;
  }): Promise<Result<KeysetPage<AccessLogEntry>>> {
    const down = this.unavailable<KeysetPage<AccessLogEntry>>();
    if (down) return down;
    const cursor = input.after === undefined ? undefined : parseLogCursor(input.after);
    if (input.after !== undefined && !cursor) return fail("VALIDATION_FAILED", "after");
    const sorted = [...this.state.log].sort(byNewest);
    const after = cursor
      ? sorted.filter(
          (e) => e.at < cursor.at || (e.at === cursor.at && e.accessLogId < cursor.accessLogId),
        )
      : sorted;
    const rows = after.slice(0, input.limit).map(clone);
    const next = after.length > input.limit ? logCursor(rows[rows.length - 1]) : undefined;
    return ok({ rows, ...(next ? { next } : {}) });
  }

  async pendingOutbox(limit: number): Promise<Result<readonly OutboxRow[]>> {
    const down = this.unavailable<readonly OutboxRow[]>();
    if (down) return down;
    const rows = [...this.state.outbox.values()]
      .filter((r) => !r.sentAt)
      .sort((a, b) =>
        a.createdAt !== b.createdAt
          ? a.createdAt < b.createdAt
            ? -1
            : 1
          : a.entry.accessLogId < b.entry.accessLogId
            ? -1
            : 1,
      )
      .slice(0, limit)
      .map((r) => ({ entry: clone(r.entry) }));
    return ok(rows);
  }

  async markSent(ids: readonly AccessLogId[], at: string): Promise<Result<number>> {
    const down = this.unavailable<number>();
    if (down) return down;
    let marked = 0;
    for (const id of ids) {
      const row = this.state.outbox.get(id);
      if (row && !row.sentAt) {
        row.sentAt = at;
        marked += 1;
      }
    }
    return ok(marked);
  }

  async oldestUnsentAgeMs(at: string): Promise<Result<number>> {
    const down = this.unavailable<number>();
    if (down) return down;
    let oldest: string | undefined;
    for (const r of this.state.outbox.values())
      if (!r.sentAt && (oldest === undefined || r.createdAt < oldest)) oldest = r.createdAt;
    return ok(oldest ? Math.max(0, Date.parse(at) - Date.parse(oldest)) : 0);
  }

  async runRetention(): Promise<Result<RetentionCounts>> {
    const down = this.unavailable<RetentionCounts>();
    if (down) return down;
    const now = this.now().getTime();
    const cutoff = new Date(now - ACCESS_LOG_RETENTION_DAYS * DAY_MS).toISOString();
    const nowIso = new Date(now).toISOString();
    let outboxRows = 0;
    for (const [id, row] of this.state.outbox) {
      if (row.sentAt && row.entry.at < cutoff) {
        this.state.outbox.delete(id);
        outboxRows += 1;
      }
    }
    const before = this.state.log.length;
    this.state.log = this.state.log.filter(
      (e) => e.at >= cutoff || this.state.outbox.has(e.accessLogId),
    );
    const logRows = before - this.state.log.length;
    let loginRows = 0;
    for (const [hash, login] of this.state.logins) {
      if (login.usedAt || login.expiresAt < nowIso) {
        this.state.logins.delete(hash);
        loginRows += 1;
      }
    }
    let counterRows = 0;
    for (const key of [...this.state.counters.keys()]) {
      const [counterKey, windowStart] = key.split("|");
      const keep = counterKey.startsWith("refused:") ? 2 * DAY_MS : 2 * 60_000;
      if (Date.parse(windowStart) < now - keep) {
        this.state.counters.delete(key);
        counterRows += 1;
      }
    }
    return ok({ logRows, outboxRows, loginRows, counterRows });
  }

  async hit(counterKey: string, windowStart: string): Promise<Result<number>> {
    const down = this.unavailable<number>();
    if (down) return down;
    if (!/^[a-z-]{1,20}:[0-9a-f]{32}$/.test(counterKey))
      return fail("INTERNAL", "counter key is not a hashed key");
    const key = `${counterKey}|${windowStart}`;
    const count = (this.state.counters.get(key) ?? 0) + 1;
    this.state.counters.set(key, count);
    return ok(count);
  }

  async close(): Promise<void> {}

  /**
   * Puts an account straight in, outside a transaction and with no log entry: only for the skeleton's
   * synthetic accounts at start-up (SKELETON_STAFF_ACCOUNTS) and tests. A clash is refused.
   */
  seedAccount(account: StaffAccount): boolean {
    if (this.state.accounts.has(account.staffId)) return false;
    if (findIdentity(this.state, account.issuer, account.subject)) return false;
    this.state.accounts.set(account.staffId, clone(account));
    return true;
  }

  /** Test-only: puts a log entry (with an already-sent outbox row when `sent`) as if written earlier. */
  seedLog(entry: AccessLogEntry, sent: boolean): void {
    this.state.log.push(clone(entry));
    this.state.outbox.set(entry.accessLogId, {
      entry: clone(entry),
      createdAt: entry.at,
      ...(sent ? { sentAt: entry.at } : {}),
    });
  }

  /** Test-only: every log entry in write order. */
  dumpLog(): AccessLogEntry[] {
    return clone(this.state.log);
  }
}

function findIdentity(state: State, issuer: string, subject: string): StaffAccount | undefined {
  for (const a of state.accounts.values())
    if (a.issuer === issuer && a.subject === subject) return clone(a);
  return undefined;
}

function appendTo(
  state: State,
  entry: AccessLogEntry,
  faults: { takeInjectedFault(): boolean },
): Result<void> {
  if (state.log.some((e) => e.accessLogId === entry.accessLogId))
    return fail("INTERNAL", "entry already exists");
  // Written as one step: the injected fault leaves neither the entry nor its outbox row.
  if (faults.takeInjectedFault()) return fail("STORE_UNAVAILABLE", "the store did not answer");
  state.log.push(clone(entry));
  state.outbox.set(entry.accessLogId, { entry: clone(entry), createdAt: entry.at });
  return okVoid();
}

class MemoryAccountsTx implements AccountsTx {
  constructor(
    private readonly state: State,
    private readonly faults: { takeInjectedFault(): boolean },
  ) {}

  async countAccounts() {
    return ok(this.state.accounts.size);
  }
  async getAccount(staffId: StaffId) {
    const a = this.state.accounts.get(staffId);
    return ok(a ? clone(a) : undefined);
  }
  async findAccountByIdentity(issuer: string, subject: string) {
    return ok(findIdentity(this.state, issuer, subject));
  }
  async countActiveOps(except?: StaffId) {
    let n = 0;
    for (const a of this.state.accounts.values())
      if (a.active && a.roles.includes("ops") && a.staffId !== except) n += 1;
    return ok(n);
  }
  async insertAccount(account: StaffAccount): Promise<Result<void>> {
    if (this.state.accounts.has(account.staffId)) return fail("INTERNAL", "account already exists");
    if (findIdentity(this.state, account.issuer, account.subject))
      return fail("VALIDATION_FAILED", "subject");
    this.state.accounts.set(account.staffId, clone(account));
    return okVoid();
  }
  async updateAccount(staffId: StaffId, patch: AccountPatch): Promise<Result<void>> {
    const a = this.state.accounts.get(staffId);
    if (!a) return fail("NOT_FOUND", "accountId");
    // As the table's guard: an anonymised account never changes again (NFR8.3).
    if (a.anonymisedAt) return fail("INTERNAL", "the store refused the request");
    if (patch.anonymise) {
      if (a.active) return fail("INTERNAL", "the store refused the request");
      a.displayName = anonymisedPlaceholder(staffId);
      a.subject = anonymisedPlaceholder(staffId);
      a.anonymisedAt = patch.anonymise.at;
      a.anonymisedBy = patch.anonymise.by;
    }
    if (patch.subject !== undefined) {
      const other = findIdentity(this.state, a.issuer, patch.subject);
      if (other && other.staffId !== staffId) return fail("VALIDATION_FAILED", "subject");
      a.subject = patch.subject;
    }
    if (patch.roles) a.roles = [...patch.roles];
    if (patch.active === true) {
      a.active = true;
      delete a.deactivatedAt;
    } else if (patch.active === false) {
      a.active = false;
      a.deactivatedAt = patch.deactivatedAt;
    }
    return okVoid();
  }
  async endSessionsOf(staffId: StaffId, reason: SessionEndReason, at: string) {
    let n = 0;
    for (const s of this.state.sessions.values()) {
      if (s.staffId === staffId && !s.endedAt) {
        s.endedAt = at;
        s.endReason = reason;
        n += 1;
      }
    }
    return ok(n);
  }
  async appendLog(entry: AccessLogEntry) {
    return appendTo(this.state, entry, this.faults);
  }
}
