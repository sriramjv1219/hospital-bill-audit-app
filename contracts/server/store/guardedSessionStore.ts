import "server-only";
import type { z } from "zod";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { entitiesOwnedBy, type OwnerUnit } from "@/contracts/server/registry/sessionKeyed";
import { STORE_POLICY } from "@/contracts/server/retry/policies";
import { ids } from "@/contracts/server/schemas/primitives";

/*
 * The owner-level guarded session store (change note CN-35; feedback-insights security-design
 * section 3). One instance per owning unit holds that owner's closed-session marker and every
 * session-keyed entity of the owner, so all of them see one marker. Every write checks the marker
 * and writes in one atomic step, so once deletion of a session has started no write for it can
 * land, whichever process it comes from (contracts BR5.9).
 *
 * Every operation is asynchronous, answers a `Result`, and has a deadline: when it is reached the
 * operation answers `STORE_UNAVAILABLE` and is not applied. The default deadline is
 * `STORE_POLICY.attemptTimeoutMs` (5 s). A real session store must make each operation one atomic
 * server-side step and cancel it on the server at its deadline (NFR8.6).
 */

/** How long a closed-session marker is kept after the last close or deletion: 24 hours. */
export const GUARDED_MARKER_TTL_MS = 24 * 60 * 60 * 1000;

/** The clock the store reads; injected so tests control time. */
export interface GuardedStoreClock {
  now(): number;
}

/** Options every operation takes. */
export interface DeadlineOptions {
  /** How long the call may take, in milliseconds; `STORE_POLICY.attemptTimeoutMs` when absent. */
  readonly deadlineMs?: number;
}

/** Options for closing and deleting: the time of the call, from the injected clock. */
export interface ClosingOptions extends DeadlineOptions {
  readonly now: number;
}

/** Options for an increment: the counter's absolute expiry, from the injected clock. */
export interface IncrementOptions extends DeadlineOptions {
  readonly expiresAt: number;
}

/** What `insertIfAbsentIfOpen` answers: the stored value, and whether this call stored it. */
export interface InsertedValue<T> {
  readonly value: T;
  readonly inserted: boolean;
}

/** One session-keyed entity of the owner, written only through the guard. */
export interface GuardedEntity<T> {
  readonly name: string;
  /** Writes the value only while the session is open; otherwise `SESSION_INVALID`. */
  putIfOpen(
    sessionId: SessionId,
    key: string,
    value: T,
    options?: DeadlineOptions,
  ): Promise<Result<void>>;
  /**
   * As `putIfOpen`, but keeps an existing value. Answers the value stored and whether this call
   * stored it, so of two racing calls exactly one answers `inserted: true` (BR3.2).
   */
  insertIfAbsentIfOpen(
    sessionId: SessionId,
    key: string,
    value: T,
    options?: DeadlineOptions,
  ): Promise<Result<InsertedValue<T>>>;
  /**
   * Adds one to a counter (an absent counter counts from 0) and sets its absolute expiry, only while
   * the session is open; answers the new count. Only for an entity whose values are numbers.
   */
  incrementIfOpen(
    sessionId: SessionId,
    key: string,
    options: IncrementOptions,
  ): Promise<Result<number>>;
  /** Removes one value while the session is open; answers whether it existed. */
  removeIfOpen(
    sessionId: SessionId,
    key: string,
    options?: DeadlineOptions,
  ): Promise<Result<{ removed: boolean }>>;
  /** The value, or `undefined`. */
  find(
    sessionId: SessionId,
    key: string,
    options?: DeadlineOptions,
  ): Promise<Result<T | undefined>>;
  /** Every value of the session, in insertion order. */
  list(sessionId: SessionId, options?: DeadlineOptions): Promise<Result<T[]>>;
}

/** The owner-level guarded session store (CN-35). */
export interface GuardedSessionStore {
  readonly owner: OwnerUnit;
  /**
   * The guarded entity `name`. The name must be one of the owner's entities in the session-keyed
   * registry; any other name is refused with an error at wiring time.
   */
  entity<T>(name: string, schema: z.ZodType<T>): GuardedEntity<T>;
  /**
   * Records the owner's marker. Safe to repeat: it keeps the first `closedAt` and sets the expiry
   * to `now` plus 24 hours.
   */
  markClosed(sessionId: SessionId, options: ClosingOptions): Promise<Result<void>>;
  /** True while the owner's marker is kept. */
  isClosed(sessionId: SessionId, options?: DeadlineOptions): Promise<Result<boolean>>;
  /**
   * Removes every row of every entity of the owner for the session, except the marker, and sets the
   * marker's expiry to `now` plus 24 hours (recording it first when it is absent).
   */
  deleteSession(sessionId: SessionId, options: ClosingOptions): Promise<Result<void>>;
  /** The entity names created through `entity` so far (tests). */
  createdEntities(): readonly string[];
}

// ---------- the in-memory implementation ----------

interface Row {
  value: unknown;
  expiresAt?: number;
}

interface SessionRows {
  marker?: { closedAt: number; expiresAt: number };
  entities: Map<string, Map<string, Row>>;
}

/**
 * The rows behind an in-memory guarded store. Two store handles built on one backing see the same
 * rows and the same marker, which is how the tests stand in for a second process.
 */
export class InMemoryGuardedBacking {
  readonly sessions = new Map<string, SessionRows>();
}

/** A test hook run before each operation; the operation is applied only if it ends in time. */
export type GuardedStoreDelay = (operation: string) => Promise<void>;
/** A test hook that makes an operation fail with the code it answers. */
export type GuardedStoreFault = (operation: string) => ErrorCode | undefined;

/** How an in-memory guarded store is built. */
export interface InMemoryGuardedStoreOptions {
  readonly clock: GuardedStoreClock;
  readonly backing?: InMemoryGuardedBacking;
  readonly delay?: GuardedStoreDelay;
  readonly fault?: GuardedStoreFault;
}

const TIMED_OUT = Symbol("timed-out");

function copy<T>(value: T): T {
  return structuredClone(value);
}

/**
 * The in-memory guarded store. Each operation is one synchronous step inside its promise, so it is
 * atomic inside one Node.js process. Rows keep an absolute expiry; expired rows are removed when
 * read and by `sweep`.
 */
export class InMemoryGuardedSessionStore implements GuardedSessionStore {
  private readonly backing: InMemoryGuardedBacking;
  private readonly clock: GuardedStoreClock;
  private readonly delay?: GuardedStoreDelay;
  private readonly fault?: GuardedStoreFault;
  private readonly allowed: ReadonlySet<string>;
  private readonly created = new Map<string, GuardedEntity<unknown>>();

  constructor(
    readonly owner: OwnerUnit,
    options: InMemoryGuardedStoreOptions,
  ) {
    this.backing = options.backing ?? new InMemoryGuardedBacking();
    this.clock = options.clock;
    this.delay = options.delay;
    this.fault = options.fault;
    this.allowed = new Set(entitiesOwnedBy(owner));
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
    return this.run("markClosed", sessionId, options, () => {
      const rows = this.rowsOf(sessionId, true);
      const closedAt = rows.marker?.closedAt ?? options.now;
      rows.marker = { closedAt, expiresAt: options.now + GUARDED_MARKER_TTL_MS };
      return okVoid();
    });
  }

  isClosed(sessionId: SessionId, options: DeadlineOptions = {}): Promise<Result<boolean>> {
    return this.run("isClosed", sessionId, options, () => ok(this.closed(sessionId)));
  }

  deleteSession(sessionId: SessionId, options: ClosingOptions): Promise<Result<void>> {
    return this.run("deleteSession", sessionId, options, () => {
      const rows = this.rowsOf(sessionId, true);
      rows.entities.clear();
      const closedAt = this.closed(sessionId) && rows.marker ? rows.marker.closedAt : options.now;
      rows.marker = { closedAt, expiresAt: options.now + GUARDED_MARKER_TTL_MS };
      return okVoid();
    });
  }

  /** When the session's marker was first recorded, while it is kept (tests). */
  closedAt(sessionId: SessionId): number | undefined {
    return this.closed(sessionId)
      ? this.backing.sessions.get(sessionId)?.marker?.closedAt
      : undefined;
  }

  /** When the session's marker expires, while it is kept (tests). */
  markerExpiresAt(sessionId: SessionId): number | undefined {
    return this.closed(sessionId)
      ? this.backing.sessions.get(sessionId)?.marker?.expiresAt
      : undefined;
  }

  /** How many rows the session holds across the owner's entities, the marker excluded (tests). */
  rowCount(sessionId: SessionId): number {
    this.purge(sessionId);
    let count = 0;
    for (const rows of this.backing.sessions.get(sessionId)?.entities.values() ?? [])
      count += rows.size;
    return count;
  }

  /** Removes every expired row and marker; a real store does this with its own row expiry. */
  sweep(): void {
    for (const sessionId of [...this.backing.sessions.keys()]) this.purge(sessionId);
  }

  // ---------- internals ----------

  private makeEntity<T>(name: string, schema: z.ZodType<T>): GuardedEntity<T> {
    const valid = (value: unknown): Result<T> => {
      const parsed = schema.safeParse(value);
      return parsed.success ? ok(parsed.data) : fail("VALIDATION_FAILED", `invalid ${name} value`);
    };
    const open = (sessionId: SessionId): Result<void> =>
      this.closed(sessionId) ? fail("SESSION_INVALID", "session deletion has started") : okVoid();
    return {
      name,
      putIfOpen: (sessionId, key, value, options = {}) =>
        this.run(`${name}.putIfOpen`, sessionId, options, () => {
          const checked = valid(value);
          if (!checked.ok) return checked;
          const isOpen = open(sessionId);
          if (!isOpen.ok) return isOpen;
          this.table(sessionId, name).set(key, { value: copy(checked.value) });
          return okVoid();
        }),
      insertIfAbsentIfOpen: (sessionId, key, value, options = {}) =>
        this.run(
          `${name}.insertIfAbsentIfOpen`,
          sessionId,
          options,
          (): Result<InsertedValue<T>> => {
            const checked = valid(value);
            if (!checked.ok) return checked;
            const isOpen = open(sessionId);
            if (!isOpen.ok) return isOpen;
            const table = this.table(sessionId, name);
            const existing = table.get(key);
            if (existing) return ok({ value: copy(existing.value as T), inserted: false });
            table.set(key, { value: copy(checked.value) });
            return ok({ value: copy(checked.value), inserted: true });
          },
        ),
      incrementIfOpen: (sessionId, key, options) =>
        this.run(`${name}.incrementIfOpen`, sessionId, options, () => {
          if (!Number.isFinite(options.expiresAt)) return fail("VALIDATION_FAILED", "expiresAt");
          const isOpen = open(sessionId);
          if (!isOpen.ok) return isOpen;
          const table = this.table(sessionId, name);
          const current = table.get(key)?.value ?? 0;
          if (typeof current !== "number") return fail("INTERNAL", `${name} is not a counter`);
          const checked = valid(current + 1);
          if (!checked.ok) return checked;
          table.set(key, { value: current + 1, expiresAt: options.expiresAt });
          return ok(current + 1);
        }),
      removeIfOpen: (sessionId, key, options = {}) =>
        this.run(`${name}.removeIfOpen`, sessionId, options, () => {
          const isOpen = open(sessionId);
          if (!isOpen.ok) return isOpen;
          return ok({ removed: this.table(sessionId, name).delete(key) });
        }),
      find: (sessionId, key, options = {}) =>
        this.run(`${name}.find`, sessionId, options, () => {
          const row = this.backing.sessions.get(sessionId)?.entities.get(name)?.get(key);
          return ok(row === undefined ? undefined : copy(row.value as T));
        }),
      list: (sessionId, options = {}) =>
        this.run(`${name}.list`, sessionId, options, () => {
          const rows = this.backing.sessions.get(sessionId)?.entities.get(name);
          return ok([...(rows?.values() ?? [])].map((row) => copy(row.value as T)));
        }),
    };
  }

  /** Runs one operation: checks the session ID, honours the deadline, then applies it at once. */
  private async run<R>(
    operation: string,
    sessionId: SessionId,
    options: DeadlineOptions,
    apply: () => Result<R>,
  ): Promise<Result<R>> {
    if (!ids.SessionId.safeParse(sessionId).success) {
      return fail("VALIDATION_FAILED", "sessionId");
    }
    const deadlineMs = options.deadlineMs ?? STORE_POLICY.attemptTimeoutMs;
    if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
      return fail("VALIDATION_FAILED", "deadlineMs");
    }
    if (this.delay) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), deadlineMs);
      });
      const done = this.delay(operation).then(() => "done" as const);
      const first = await Promise.race([done, timeout]);
      clearTimeout(timer);
      if (first === TIMED_OUT) return fail("STORE_UNAVAILABLE", "session store deadline reached");
    }
    const code = this.fault?.(operation);
    if (code) return fail(code, "session store fault");
    this.purge(sessionId);
    return apply();
  }

  private closed(sessionId: SessionId): boolean {
    const marker = this.backing.sessions.get(sessionId)?.marker;
    return marker !== undefined && marker.expiresAt > this.clock.now();
  }

  private rowsOf(sessionId: SessionId, create: boolean): SessionRows {
    let rows = this.backing.sessions.get(sessionId);
    if (!rows) {
      rows = { entities: new Map() };
      if (create) this.backing.sessions.set(sessionId, rows);
    }
    return rows;
  }

  private table(sessionId: SessionId, name: string): Map<string, Row> {
    const rows = this.rowsOf(sessionId, true);
    let table = rows.entities.get(name);
    if (!table) {
      table = new Map();
      rows.entities.set(name, table);
    }
    return table;
  }

  /** Drops the session's expired rows and marker, and the session when nothing is left. */
  private purge(sessionId: string): void {
    const rows = this.backing.sessions.get(sessionId);
    if (!rows) return;
    const now = this.clock.now();
    if (rows.marker && rows.marker.expiresAt <= now) rows.marker = undefined;
    for (const [name, table] of rows.entities) {
      for (const [key, row] of table) {
        if (row.expiresAt !== undefined && row.expiresAt <= now) table.delete(key);
      }
      if (table.size === 0) rows.entities.delete(name);
    }
    if (!rows.marker && rows.entities.size === 0) this.backing.sessions.delete(sessionId);
  }
}
