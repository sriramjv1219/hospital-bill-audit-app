import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { ClosedSessionMarker } from "@/contracts/types/shapes";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";

/** How long a closed-session marker is kept: longer than any request's time limit. */
export const MARKER_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The per-owner late-write guard (BR5.9, NFR8.2; security-design.md section 6).
 *
 * - `closed`: sessions whose deletion has started (the ClosedSessionMarker), kept 24 hours.
 * - `inFlight`: writes in progress per session.
 *
 * `beginWrite` checks the marker and counts the write in one synchronous step, so in the
 * one Node.js process no write can slip between the check and the count. `close` marks
 * the session and resolves once every write that passed the check has finished.
 */
export class LateWriteGuard {
  private readonly closed = new Map<string, number>();
  private readonly inFlight = new Map<string, number>();
  private readonly waiters = new Map<string, (() => void)[]>();

  /** Starts a write; `SESSION_INVALID` once deletion of the session has started. */
  beginWrite(sessionId: SessionId): Result<void> {
    this.purgeExpired();
    if (this.closed.has(sessionId)) {
      return fail("SESSION_INVALID", "session deletion has started");
    }
    this.inFlight.set(sessionId, (this.inFlight.get(sessionId) ?? 0) + 1);
    return okVoid();
  }

  /** Ends a write started with `beginWrite`; wakes `close` when it was the last one. */
  endWrite(sessionId: SessionId): void {
    const count = (this.inFlight.get(sessionId) ?? 0) - 1;
    if (count > 0) {
      this.inFlight.set(sessionId, count);
      return;
    }
    this.inFlight.delete(sessionId);
    const waiting = this.waiters.get(sessionId) ?? [];
    this.waiters.delete(sessionId);
    for (const wake of waiting) wake();
  }

  /** Runs `write` between `beginWrite` and `endWrite`. */
  async run<T>(sessionId: SessionId, write: () => Promise<Result<T>>): Promise<Result<T>> {
    const started = this.beginWrite(sessionId);
    if (!started.ok) return started;
    try {
      return await write();
    } finally {
      this.endWrite(sessionId);
    }
  }

  /**
   * Records the closed-session marker and resolves once no write for the session is in
   * flight. Calling it again is safe and keeps the first `closedAt`.
   */
  close(sessionId: SessionId): Promise<void> {
    this.purgeExpired();
    if (!this.closed.has(sessionId)) this.closed.set(sessionId, Date.now());
    if (!this.inFlight.has(sessionId)) return Promise.resolve();
    return new Promise((resolve) => {
      const waiting = this.waiters.get(sessionId) ?? [];
      waiting.push(resolve);
      this.waiters.set(sessionId, waiting);
    });
  }

  /**
   * Records the local closed marker (a second call keeps the first) and resolves when no write for
   * the session is in flight, or at `deadlineAt` (an instant on `clock`), whichever is first
   * (change note CN-36). It never fails silently: at the deadline it answers `{ drained: false }`.
   * The guarded session store, not this in-process guard, is the authority on "deletion has
   * started" across processes.
   */
  closeWithin(
    sessionId: SessionId,
    options: { deadlineAt: number; clock: { now(): number } },
  ): Promise<Result<{ drained: boolean }>> {
    const { deadlineAt, clock } = options;
    if (!Number.isFinite(deadlineAt)) {
      return Promise.resolve(fail("VALIDATION_FAILED", "deadlineAt"));
    }
    const now = clock.now();
    this.purgeExpired(now);
    if (!this.closed.has(sessionId)) this.closed.set(sessionId, now);
    if (!this.inFlight.has(sessionId)) return Promise.resolve(ok({ drained: true }));
    const remaining = deadlineAt - now;
    if (remaining <= 0) return Promise.resolve(ok({ drained: false }));
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        resolve(ok({ drained: true }));
      };
      const waiting = this.waiters.get(sessionId) ?? [];
      waiting.push(wake);
      this.waiters.set(sessionId, waiting);
      const timer = setTimeout(() => {
        const still = (this.waiters.get(sessionId) ?? []).filter((w) => w !== wake);
        if (still.length > 0) this.waiters.set(sessionId, still);
        else this.waiters.delete(sessionId);
        resolve(ok({ drained: false }));
      }, remaining);
    });
  }

  /** True while the session's closed marker is kept. */
  isClosed(sessionId: SessionId): boolean {
    this.purgeExpired();
    return this.closed.has(sessionId);
  }

  /** The session's closed marker; it holds only the session ID and when it was closed. */
  marker(sessionId: SessionId): ClosedSessionMarker | undefined {
    this.purgeExpired();
    const closedAt = this.closed.get(sessionId);
    return closedAt === undefined
      ? undefined
      : { sessionId, closedAt: new Date(closedAt).toISOString() };
  }

  /** Writes in flight for the session. */
  inFlightCount(sessionId: SessionId): number {
    return this.inFlight.get(sessionId) ?? 0;
  }

  /** Removes markers older than 24 hours. */
  purgeExpired(now: number = Date.now()): void {
    for (const [sessionId, closedAt] of this.closed) {
      if (now - closedAt >= MARKER_TTL_MS) this.closed.delete(sessionId);
    }
  }
}
