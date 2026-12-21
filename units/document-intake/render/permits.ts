// The renderer permits (LC-6a; scalability-design section 2; Q1 corrections R-11 and R-14;
// code-generation Step 13). Four service-wide permits with 90 s leases; at most 10 live waiting
// tickets in arrival order; one permit per session. A waiter may pass older live tickets whose
// sessions already hold a permit (R-11), because those tickets cannot be served yet. A waiter
// tries again on every release notice and every 250 ms; a wait over 10 s deletes its ticket and
// answers busy. Released and expired permits have their holder fields cleared (R-14).
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { FileId, SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import type { IntakeClock, Sleep } from "@/units/document-intake/boundary";

/** A permit's lease: longer than the longest cut, about 70 s (scalability-design section 2). */
export const PERMIT_LEASE_MS = 90_000;
/** The most live tickets waiting across the service; an 11th is refused at once. */
export const MAX_TICKETS = 10;
/** A waiter gives up after this long. */
export const PERMIT_WAIT_MS = 10_000;
/** A waiter tries again this often, in case a release notice is missed. */
export const PERMIT_RETRY_MS = 250;
/** A ticket this old belongs to a process that died, and is skipped. */
export const DEAD_TICKET_MS = 15_000;

/** The two designed busy answers of a permit wait (observability-design `busy` reasons). */
export const BUSY_QUEUE_FULL = "renderer-queue-full";
export const BUSY_WAIT = "renderer-wait";

/** A held permit. */
export interface PermitLease {
  readonly slot: number;
  readonly sessionId: SessionId;
  readonly fileId: FileId;
  readonly takenAt: number;
  /** How long the caller waited for it, in ms. */
  readonly waitedMs: number;
}

/** The service-wide renderer permits. */
export interface RendererPermits {
  /** Takes a permit, or answers STORE_UNAVAILABLE with reason `renderer-queue-full` or `renderer-wait`. */
  acquire(request: {
    readonly sessionId: SessionId;
    readonly fileId: FileId;
  }): Promise<Result<PermitLease>>;
  /** Gives a permit back; a lease that expired and was retaken by another is left alone. */
  release(lease: PermitLease): Promise<void>;
  /** Permits held now (the gauge). */
  held(): Promise<number>;
  /** Whether a live permit is held for the file now (the clean-up job's stuck-cut check, BR9.4). */
  holdsPermit(fileId: FileId): Promise<boolean>;
}

/** One permit row. */
export interface PermitRow {
  readonly slot: number;
  sessionId?: SessionId;
  fileId?: FileId;
  processId?: string;
  leaseUntil: number;
}

/** One waiting ticket. */
export interface TicketRow {
  readonly ticketId: number;
  readonly sessionId: SessionId;
  readonly fileId: FileId;
  readonly processId: string;
  readonly arrivedAt: number;
}

/** True when a lease is live at `now`. */
export const isLive = (row: PermitRow, now: number) =>
  row.leaseUntil > now && row.sessionId !== undefined;

/**
 * May `mine` take a permit now? Not when its session already holds a live permit; not when an
 * older live ticket waits whose session does not hold a permit (arrival order, with the R-11
 * skip). Dead tickets (over 15 s old) are ignored.
 */
export function mayTake(
  mine: Pick<TicketRow, "ticketId" | "sessionId" | "arrivedAt">,
  permits: readonly PermitRow[],
  tickets: readonly TicketRow[],
  now: number,
): boolean {
  const holding = new Set(permits.filter((p) => isLive(p, now)).map((p) => p.sessionId));
  if (holding.has(mine.sessionId)) return false;
  return !tickets.some(
    (t) =>
      t.ticketId !== mine.ticketId &&
      (t.arrivedAt < mine.arrivedAt ||
        (t.arrivedAt === mine.arrivedAt && t.ticketId < mine.ticketId)) &&
      now - t.arrivedAt < DEAD_TICKET_MS &&
      !holding.has(t.sessionId),
  );
}

/** The live tickets at `now`. */
export const liveTickets = (tickets: readonly TicketRow[], now: number) =>
  tickets.filter((t) => now - t.arrivedAt < DEAD_TICKET_MS);

/** What the waiting loop needs from a permit store. */
export interface PermitBackend {
  /** Adds a ticket unless 10 live ones wait; answers its row, or `undefined` when full. */
  addTicket(sessionId: SessionId, fileId: FileId, now: number): Promise<TicketRow | undefined>;
  /** Takes a free permit for the ticket if the rules allow it now, deleting the ticket. */
  tryTake(ticket: TicketRow, now: number): Promise<PermitRow | undefined>;
  deleteTicket(ticket: TicketRow): Promise<void>;
  /** Waits for a release notice or `ms`, whichever comes first. */
  waitForNotice(ms: number): Promise<void>;
}

/** The waiting loop shared by the in-memory and PostgreSQL permits. */
export async function acquireWith(
  backend: PermitBackend,
  clock: IntakeClock,
  request: { readonly sessionId: SessionId; readonly fileId: FileId },
): Promise<Result<PermitLease>> {
  const started = clock.now();
  const ticket = await backend.addTicket(request.sessionId, request.fileId, started);
  if (!ticket) return fail("STORE_UNAVAILABLE", BUSY_QUEUE_FULL);
  try {
    for (;;) {
      const now = clock.now();
      const taken = await backend.tryTake(ticket, now);
      if (taken) {
        return ok({
          slot: taken.slot,
          sessionId: request.sessionId,
          fileId: request.fileId,
          takenAt: now,
          waitedMs: now - started,
        });
      }
      const left = started + PERMIT_WAIT_MS - clock.now();
      if (left <= 0) {
        await backend.deleteTicket(ticket);
        return fail("STORE_UNAVAILABLE", BUSY_WAIT);
      }
      await backend.waitForNotice(Math.min(PERMIT_RETRY_MS, left));
    }
  } catch {
    await backend.deleteTicket(ticket).catch(() => undefined);
    return fail("STORE_UNAVAILABLE", "renderer permits unavailable");
  }
}

/** The in-memory permits: the same rules, for unit tests and the dev and E2E profile. */
export class InMemoryPermits implements RendererPermits, PermitBackend {
  readonly rows: PermitRow[];
  readonly tickets: TicketRow[] = [];
  private nextTicket = 1;
  private waiters: (() => void)[] = [];

  constructor(
    private readonly clock: IntakeClock,
    private readonly sleep: Sleep,
    count = 4,
    private readonly processId = "dev",
  ) {
    this.rows = Array.from({ length: count }, (_, i) => ({ slot: i + 1, leaseUntil: -Infinity }));
  }

  acquire(request: {
    readonly sessionId: SessionId;
    readonly fileId: FileId;
  }): Promise<Result<PermitLease>> {
    return acquireWith(this, this.clock, request);
  }

  async release(lease: PermitLease): Promise<void> {
    const row = this.rows.find((r) => r.slot === lease.slot);
    if (row && row.fileId === lease.fileId && row.sessionId === lease.sessionId) this.clear(row);
    this.notify();
  }

  async held(): Promise<number> {
    const now = this.clock.now();
    return this.rows.filter((r) => isLive(r, now)).length;
  }

  async addTicket(
    sessionId: SessionId,
    fileId: FileId,
    now: number,
  ): Promise<TicketRow | undefined> {
    if (liveTickets(this.tickets, now).length >= MAX_TICKETS) return undefined;
    const ticket = {
      ticketId: this.nextTicket++,
      sessionId,
      fileId,
      processId: this.processId,
      arrivedAt: now,
    };
    this.tickets.push(ticket);
    return ticket;
  }

  async tryTake(ticket: TicketRow, now: number): Promise<PermitRow | undefined> {
    for (const row of this.rows) if (row.leaseUntil <= now && row.sessionId) this.clear(row);
    if (!mayTake(ticket, this.rows, this.tickets, now)) return undefined;
    const free = this.rows.find((r) => r.leaseUntil <= now);
    if (!free) return undefined;
    free.sessionId = ticket.sessionId;
    free.fileId = ticket.fileId;
    free.processId = ticket.processId;
    free.leaseUntil = now + PERMIT_LEASE_MS;
    await this.deleteTicket(ticket);
    return { ...free };
  }

  async deleteTicket(ticket: TicketRow): Promise<void> {
    const at = this.tickets.findIndex((t) => t.ticketId === ticket.ticketId);
    if (at >= 0) this.tickets.splice(at, 1);
  }

  /** Deletes tickets that arrived before `before` (the clean-up job); answers how many. */
  expireTickets(before: number): number {
    const kept = this.tickets.filter((t) => t.arrivedAt >= before);
    const n = this.tickets.length - kept.length;
    this.tickets.splice(0, this.tickets.length, ...kept);
    return n;
  }

  /** True while a live lease is held for the file: a renderer call is under way (BR9.4). */
  async holdsPermit(fileId: FileId): Promise<boolean> {
    const now = this.clock.now();
    return this.rows.some((r) => r.fileId === fileId && isLive(r, now));
  }

  async waitForNotice(ms: number): Promise<void> {
    let wake!: () => void;
    const notice = new Promise<void>((resolve) => {
      wake = resolve;
    });
    this.waiters.push(wake);
    await Promise.race([notice, this.sleep(ms)]);
    this.waiters = this.waiters.filter((w) => w !== wake);
  }

  private clear(row: PermitRow): void {
    delete row.sessionId;
    delete row.fileId;
    delete row.processId;
    row.leaseUntil = -Infinity;
  }

  private notify(): void {
    const waiting = this.waiters;
    this.waiters = [];
    for (const wake of waiting) wake();
  }
}
