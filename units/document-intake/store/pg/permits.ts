import "server-only";
import { Client, type PoolClient } from "pg";
import type { Result } from "@/contracts/types/errors";
import type { FileId, SessionId } from "@/contracts/types/ids";
import type { IntakeClock, Sleep } from "@/units/document-intake/boundary";
import {
  acquireWith,
  DEAD_TICKET_MS,
  MAX_TICKETS,
  PERMIT_LEASE_MS,
  type PermitBackend,
  type PermitLease,
  type PermitRow,
  type RendererPermits,
  type TicketRow,
} from "@/units/document-intake/render/permits";
import type { IntakePool } from "@/units/document-intake/store/pg/pool";

/*
 * The renderer permits in PostgreSQL (LC-6a; scalability-design section 2; R-11, R-14;
 * code-generation Step 13). Times are the database's own clock, so every process agrees. A take
 * runs in one short transaction: expired holders are cleared, the rules of `mayTake` are checked in
 * SQL, and a free row is taken with `FOR UPDATE SKIP LOCKED`. A per-session advisory lock keeps one
 * session from taking two permits through two processes at once, and a service-wide one keeps the
 * ticket count at 10. Every release sends `NOTIFY renderer_permit`; each web process holds one
 * listening connection and wakes its waiters, who also try again every 250 ms, so a cut listening
 * connection only slows the wake-up.
 */

/** The notification channel. */
export const PERMIT_CHANNEL = "renderer_permit";

const TICKETS_LOCK = "di-renderer-tickets";

async function inTx<T>(client: PoolClient, body: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    const out = await body();
    await client.query("COMMIT");
    return out;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

/** The PostgreSQL permits of one process. */
export class PgPermits implements RendererPermits, PermitBackend {
  private listener?: Client;
  private listening?: Promise<void>;
  private waiters: (() => void)[] = [];

  constructor(
    private readonly db: IntakePool,
    private readonly clock: IntakeClock,
    private readonly sleep: Sleep,
    private readonly processId: string,
  ) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(processId))
      throw new Error("process ID is not a plain label");
  }

  acquire(request: {
    readonly sessionId: SessionId;
    readonly fileId: FileId;
  }): Promise<Result<PermitLease>> {
    void this.listen();
    return acquireWith(this, this.clock, request);
  }

  async release(lease: PermitLease): Promise<void> {
    const client = await this.db.pool.connect();
    try {
      await client.query(
        `UPDATE document_intake.renderer_permit
         SET session_id = NULL, file_id = NULL, process_id = NULL, lease_until = '-infinity'
         WHERE slot = $1 AND session_id = $2 AND file_id = $3`,
        [lease.slot, lease.sessionId, lease.fileId],
      );
      await client.query("SELECT pg_notify($1, '')", [PERMIT_CHANNEL]);
    } finally {
      client.release();
    }
  }

  async held(): Promise<number> {
    const r = await this.db.pool.query(
      `SELECT count(*)::int AS n FROM document_intake.renderer_permit
       WHERE session_id IS NOT NULL AND lease_until > clock_timestamp()`,
    );
    return r.rows[0].n as number;
  }

  /** True while a live lease is held for the file: a renderer call is under way (BR9.4). */
  async holdsPermit(fileId: FileId): Promise<boolean> {
    const r = await this.db.pool.query(
      `SELECT 1 FROM document_intake.renderer_permit
       WHERE file_id = $1 AND lease_until > clock_timestamp()`,
      [fileId],
    );
    return (r.rowCount ?? 0) > 0;
  }

  /** The permit rows (the start-up check against DOCUMENT_INTAKE_PERMITS). */
  async rowCount(): Promise<number> {
    const r = await this.db.pool.query(
      "SELECT count(*)::int AS n FROM document_intake.renderer_permit",
    );
    return r.rows[0].n as number;
  }

  async addTicket(sessionId: SessionId, fileId: FileId): Promise<TicketRow | undefined> {
    const client = await this.db.pool.connect();
    try {
      return await inTx(client, async () => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [TICKETS_LOCK]);
        await client.query(
          "DELETE FROM document_intake.renderer_ticket WHERE arrived_at < clock_timestamp() - interval '1 minute'",
        );
        const r = await client.query(
          `INSERT INTO document_intake.renderer_ticket (session_id, file_id, process_id)
           SELECT $1, $2, $3
           WHERE (SELECT count(*) FROM document_intake.renderer_ticket
                  WHERE arrived_at > clock_timestamp() - make_interval(secs => $4::double precision / 1000)) < $5
           RETURNING ticket_id, session_id, file_id, process_id, arrived_at`,
          [sessionId, fileId, this.processId, DEAD_TICKET_MS, MAX_TICKETS],
        );
        const row = r.rows[0];
        if (!row) return undefined;
        return {
          ticketId: row.ticket_id as number,
          sessionId: row.session_id as SessionId,
          fileId: row.file_id as FileId,
          processId: row.process_id as string,
          arrivedAt: row.arrived_at as number,
        };
      });
    } finally {
      client.release();
    }
  }

  async tryTake(ticket: TicketRow): Promise<PermitRow | undefined> {
    const client = await this.db.pool.connect();
    try {
      return await inTx(client, async () => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext('di-permit:' || $1))", [
          ticket.sessionId,
        ]);
        // R-14: an expired lease's holder fields are cleared.
        await client.query(
          `UPDATE document_intake.renderer_permit
           SET session_id = NULL, file_id = NULL, process_id = NULL, lease_until = '-infinity'
           WHERE slot IN (SELECT slot FROM document_intake.renderer_permit
                          WHERE session_id IS NOT NULL AND lease_until <= clock_timestamp()
                          FOR UPDATE SKIP LOCKED)`,
        );
        const rules = await client.query(
          `SELECT
             EXISTS (SELECT 1 FROM document_intake.renderer_permit
                     WHERE session_id = $1 AND lease_until > clock_timestamp()) AS mine_held,
             EXISTS (SELECT 1 FROM document_intake.renderer_ticket t, document_intake.renderer_ticket me
                     WHERE me.ticket_id = $2 AND t.ticket_id <> me.ticket_id
                       AND (t.arrived_at, t.ticket_id) < (me.arrived_at, me.ticket_id)
                       AND t.arrived_at > clock_timestamp() - make_interval(secs => $3::double precision / 1000)
                       AND NOT EXISTS (SELECT 1 FROM document_intake.renderer_permit p
                                       WHERE p.session_id = t.session_id AND p.lease_until > clock_timestamp())
                    ) AS blocked`,
          [ticket.sessionId, ticket.ticketId, DEAD_TICKET_MS],
        );
        if (rules.rows[0].mine_held || rules.rows[0].blocked) return undefined;
        const free = await client.query(
          `SELECT slot FROM document_intake.renderer_permit WHERE lease_until <= clock_timestamp()
           ORDER BY slot LIMIT 1 FOR UPDATE SKIP LOCKED`,
        );
        if (!free.rows[0]) return undefined;
        const taken = await client.query(
          `UPDATE document_intake.renderer_permit
           SET session_id = $2, file_id = $3, process_id = $4,
               lease_until = clock_timestamp() + make_interval(secs => $5::double precision / 1000)
           WHERE slot = $1 RETURNING slot, session_id, file_id, process_id, lease_until`,
          [free.rows[0].slot, ticket.sessionId, ticket.fileId, this.processId, PERMIT_LEASE_MS],
        );
        await client.query("DELETE FROM document_intake.renderer_ticket WHERE ticket_id = $1", [
          ticket.ticketId,
        ]);
        const row = taken.rows[0];
        return {
          slot: row.slot as number,
          sessionId: row.session_id as SessionId,
          fileId: row.file_id as FileId,
          processId: row.process_id as string,
          leaseUntil: row.lease_until as number,
        };
      });
    } finally {
      client.release();
    }
  }

  async deleteTicket(ticket: TicketRow): Promise<void> {
    await this.db.pool.query("DELETE FROM document_intake.renderer_ticket WHERE ticket_id = $1", [
      ticket.ticketId,
    ]);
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

  /** True while the listening connection is up (tests). */
  get isListening(): boolean {
    return this.listener !== undefined;
  }

  /** Opens the one listening connection, if not open; a failure leaves the 250 ms retry. */
  listen(): Promise<void> {
    if (this.listener || this.listening) return this.listening ?? Promise.resolve();
    this.listening = (async () => {
      const client = new Client({ connectionString: this.db.connectionString });
      const drop = () => {
        if (this.listener === client) this.listener = undefined;
      };
      client.on("error", drop);
      client.on("end", drop);
      client.on("notification", (message) => {
        if (message.channel !== PERMIT_CHANNEL) return;
        const waiting = this.waiters;
        this.waiters = [];
        for (const w of waiting) w();
      });
      try {
        await client.connect();
        await client.query(`LISTEN ${PERMIT_CHANNEL}`);
        this.listener = client;
      } catch {
        await client.end().catch(() => undefined);
      } finally {
        this.listening = undefined;
      }
    })();
    return this.listening;
  }

  /** Cuts the listening connection (tests of the cut-connection path) or closes it at shut-down. */
  async stopListening(): Promise<void> {
    const client = this.listener;
    this.listener = undefined;
    await client?.end().catch(() => undefined);
  }
}
