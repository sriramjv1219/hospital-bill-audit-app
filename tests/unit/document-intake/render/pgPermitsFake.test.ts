// The PostgreSQL permits' statements, rule answers and listening connection (code-generation
// Step 14), checked against scripted clients. The real-database behaviour (two processes, the
// lease, R-11 and R-14) is covered by tests/db/document-intake/permits.test.ts. Synthetic values.
import { EventEmitter } from "node:events";
import type { Pool, PoolClient } from "pg";
import type { FileId, SessionId } from "@/contracts/types/ids";

const listeners: FakeListener[] = [];
let listenFails = false;
class FakeListener extends EventEmitter {
  ended = false;
  constructor(readonly options: unknown) {
    super();
    listeners.push(this);
  }
  async connect() {
    if (listenFails) throw new Error("refused");
  }
  async query() {
    return { rows: [] };
  }
  async end() {
    this.ended = true;
  }
}
jest.mock("pg", () => ({
  ...jest.requireActual("pg"),
  Client: jest.fn((o: unknown) => new FakeListener(o)),
}));

import { PERMIT_CHANNEL, PgPermits } from "@/units/document-intake/store/pg/permits";

const S = `ses_${"A".repeat(22)}` as SessionId;
const F = `fil_${"F".repeat(22)}` as FileId;
const ticket = { ticketId: 7, sessionId: S, fileId: F, processId: "web-1", arrivedAt: 1 };

type Handler = (text: string, values: unknown[]) => unknown;

function permitsWith(
  handle: Handler,
  sleep: (ms: number) => Promise<void> = async () => undefined,
) {
  const log: string[] = [];
  let released = 0;
  const run = async (text: string, values: unknown[] = []) => {
    log.push(text.replace(/\s+/g, " ").trim());
    const a = handle(text, values);
    if (a instanceof Error) throw a;
    return (a as object | undefined) ?? { rows: [] };
  };
  const client = { query: run, release: () => void released++ } as unknown as PoolClient;
  const pool = { connect: async () => client, query: run } as unknown as Pool;
  const permits = new PgPermits(
    { process: "web", pool, connectionString: "postgres://x@h/db" },
    { now: () => 0 },
    sleep,
    "web-1",
  );
  return { permits, log, releasedCount: () => released };
}

afterEach(() => {
  listeners.length = 0;
  listenFails = false;
});

describe("PgPermits with scripted clients", () => {
  it("refuses a process ID that is not a plain label", () => {
    expect(() => permitsWith(() => undefined).permits).not.toThrow();
    const pool = {} as Pool;
    expect(
      () =>
        new PgPermits(
          { process: "web", pool, connectionString: "x" },
          { now: () => 0 },
          async () => undefined,
          "web 1;",
        ),
    ).toThrow();
  });

  it("releases a lease and notifies, and counts held and total rows", async () => {
    const { permits, log, releasedCount } = permitsWith((t) =>
      t.includes("count(*)::int")
        ? { rows: [{ n: t.includes("lease_until >") ? 2 : 4 }] }
        : undefined,
    );
    await permits.release({ slot: 1, sessionId: S, fileId: F, leaseUntil: 0 } as never);
    expect(
      log.some((l) => l.startsWith("UPDATE document_intake.renderer_permit SET session_id = NULL")),
    ).toBe(true);
    expect(log).toContain("SELECT pg_notify($1, '')");
    expect(releasedCount()).toBe(1);
    expect(await permits.held()).toBe(2);
    expect(await permits.rowCount()).toBe(4);
    await permits.deleteTicket(ticket);
    expect(log.at(-1)).toBe("DELETE FROM document_intake.renderer_ticket WHERE ticket_id = $1");
  });

  it("adds a ticket under the service-wide lock, or answers none when ten are queued", async () => {
    let full = false;
    const { permits, log } = permitsWith((t) => {
      if (t.includes("INSERT INTO document_intake.renderer_ticket"))
        return {
          rows: full
            ? []
            : [{ ticket_id: 7, session_id: S, file_id: F, process_id: "web-1", arrived_at: 1 }],
        };
      return undefined;
    });
    expect(await permits.addTicket(S, F)).toEqual(ticket);
    expect(log).toContain("SELECT pg_advisory_xact_lock(hashtext($1))");
    expect(log.at(-1)).toBe("COMMIT");
    full = true;
    expect(await permits.addTicket(S, F)).toBeUndefined();
  });

  it("rolls back and rethrows a failed take", async () => {
    const { permits, log } = permitsWith((t) =>
      t.includes("mine_held") ? new Error("lost") : undefined,
    );
    await expect(permits.tryTake(ticket)).rejects.toThrow("lost");
    expect(log.at(-1)).toBe("ROLLBACK");
  });

  it("takes no permit when the session holds one, an earlier ticket waits, or none is free", async () => {
    for (const rules of [
      { mine_held: true, blocked: false },
      { mine_held: false, blocked: true },
    ]) {
      const { permits } = permitsWith((t) =>
        t.includes("mine_held") ? { rows: [rules] } : undefined,
      );
      expect(await permits.tryTake(ticket)).toBeUndefined();
    }
    const { permits } = permitsWith((t) =>
      t.includes("mine_held") ? { rows: [{ mine_held: false, blocked: false }] } : undefined,
    );
    expect(await permits.tryTake(ticket)).toBeUndefined();
  });

  it("takes a free permit and removes its ticket", async () => {
    const { permits, log } = permitsWith((t) => {
      if (t.includes("mine_held")) return { rows: [{ mine_held: false, blocked: false }] };
      if (t.includes("ORDER BY slot LIMIT 1")) return { rows: [{ slot: 3 }] };
      if (t.includes("RETURNING slot"))
        return {
          rows: [{ slot: 3, session_id: S, file_id: F, process_id: "web-1", lease_until: 90_000 }],
        };
      return undefined;
    });
    expect(await permits.tryTake(ticket)).toEqual({
      slot: 3,
      sessionId: S,
      fileId: F,
      processId: "web-1",
      leaseUntil: 90_000,
    });
    expect(log).toContain("DELETE FROM document_intake.renderer_ticket WHERE ticket_id = $1");
  });

  it("listens once, wakes waiters on its channel only, and drops a cut connection", async () => {
    let sleeping: (() => void) | undefined;
    const { permits } = permitsWith(
      () => undefined,
      () => new Promise<void>((r) => (sleeping = r)),
    );
    await Promise.all([permits.listen(), permits.listen()]);
    expect(listeners).toHaveLength(1);
    expect(permits.isListening).toBe(true);
    await permits.listen();
    expect(listeners).toHaveLength(1);

    const waiting = permits.waitForNotice(10_000);
    listeners[0].emit("notification", { channel: "something-else" });
    listeners[0].emit("notification", { channel: PERMIT_CHANNEL });
    await waiting;

    const slept = permits.waitForNotice(250);
    sleeping?.();
    await slept;

    listeners[0].emit("error", new Error("cut"));
    expect(permits.isListening).toBe(false);
    await permits.listen();
    expect(listeners).toHaveLength(2);
    listeners[1].emit("end");
    expect(permits.isListening).toBe(false);
  });

  it("leaves the retry when the listening connection cannot open, and stops listening on request", async () => {
    listenFails = true;
    const { permits } = permitsWith(() => undefined);
    await permits.listen();
    expect(permits.isListening).toBe(false);
    expect(listeners[0].ended).toBe(true);
    listenFails = false;
    await permits.listen();
    expect(permits.isListening).toBe(true);
    await permits.stopListening();
    expect(permits.isListening).toBe(false);
    expect(listeners[1].ended).toBe(true);
    await permits.stopListening();
  });
});
