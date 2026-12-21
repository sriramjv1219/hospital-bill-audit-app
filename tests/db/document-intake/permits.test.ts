// Step 14: the renderer permits in PostgreSQL (scalability-design section 2; R-11, R-12, R-14), with
// two stores standing for two web processes, the NOTIFY wake-up and a cut listening connection.
// Synthetic IDs only.
import { newId } from "@/contracts/server/ids/newId";
import { realSleep, systemClock } from "@/units/document-intake/boundary";
import {
  BUSY_QUEUE_FULL,
  BUSY_WAIT,
  type PermitLease,
} from "@/units/document-intake/render/permits";
import { PgArrivalLog } from "@/units/document-intake/store/pg/arrivals";
import { PgPermits } from "@/units/document-intake/store/pg/permits";
import { createIntakePool, type IntakePool } from "@/units/document-intake/store/pg/pool";
import { createDiTestDatabase, describeDb, type DiTestDatabase } from "./diDbHarness";

jest.setTimeout(120_000);

describeDb("document-intake renderer permits in PostgreSQL", () => {
  let db: DiTestDatabase;
  const pools: IntakePool[] = [];
  const permits: PgPermits[] = [];

  async function process(id: string, sleep = realSleep): Promise<PgPermits> {
    const pool = createIntakePool("web", {
      connectionString: await db.urlFor("di_web"),
      allowPlainConnection: true,
    });
    if (!pool.ok) throw new Error(pool.error.reason);
    pools.push(pool.value);
    const p = new PgPermits(pool.value, systemClock, sleep, id);
    permits.push(p);
    return p;
  }

  async function reset(): Promise<void> {
    await db.admin().query(`UPDATE document_intake.renderer_permit
      SET session_id = NULL, file_id = NULL, process_id = NULL, lease_until = '-infinity'`);
    await db.admin().query("DELETE FROM document_intake.renderer_ticket");
  }

  beforeAll(async () => {
    db = await createDiTestDatabase();
  });
  afterEach(async () => {
    await reset();
    // Each test's processes close their connections, so the role's limit of 26 is never reached.
    for (const p of permits.splice(0)) await p.stopListening();
    for (const p of pools.splice(0)) await p.pool.end();
  });
  afterAll(async () => {
    await db.drop();
  });

  const ask = () => ({ sessionId: newId("SessionId"), fileId: newId("FileId") });

  it("never holds more than 4 permits across two processes, and frees them on release", async () => {
    const a = await process("web-a");
    const b = await process("web-b");
    const answers = await Promise.all(
      Array.from({ length: 6 }, (_, i) => (i % 2 === 0 ? a : b).acquire(ask())),
    );
    // Two waited the full 10 s while four held their permits.
    expect(answers.filter((x) => x.ok)).toHaveLength(4);
    expect(answers.filter((x) => !x.ok).map((x) => !x.ok && x.error.reason)).toEqual([
      BUSY_WAIT,
      BUSY_WAIT,
    ]);
    expect(await a.held()).toBe(4);
    for (const x of answers) if (x.ok) await a.release(x.value);
    expect(await b.held()).toBe(0);
    const rows = await db
      .admin()
      .query(
        "SELECT count(*)::int AS n FROM document_intake.renderer_permit WHERE session_id IS NOT NULL",
      );
    expect(rows.rows[0].n).toBe(0);
  });

  it("gives one session one permit across processes", async () => {
    const a = await process("web-c");
    const b = await process("web-d");
    const sessionId = newId("SessionId");
    const [x, y] = await Promise.all([
      a.acquire({ sessionId, fileId: newId("FileId") }),
      b.acquire({ sessionId, fileId: newId("FileId") }),
    ]);
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
    for (const r of [x, y]) if (r.ok) await a.release(r.value);
  });

  it("refuses the 11th live waiter at once", async () => {
    const a = await process("web-e");
    for (let i = 0; i < 10; i += 1) await a.addTicket(newId("SessionId"), newId("FileId"));
    const started = Date.now();
    const eleventh = await a.acquire(ask());
    expect(eleventh.ok ? "ok" : eleventh.error.reason).toBe(BUSY_QUEUE_FULL);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("wakes a waiter through NOTIFY, without the 250 ms retry", async () => {
    // This process's retry sleep is far longer than the test allows, so only a notice can wake it.
    const slow = await process("web-f", () => new Promise((r) => setTimeout(r, 8_000)));
    const holder = await process("web-g");
    await slow.listen();
    expect(slow.isListening).toBe(true);
    const held: PermitLease[] = [];
    for (let i = 0; i < 4; i += 1) {
      const r = await holder.acquire(ask());
      if (r.ok) held.push(r.value);
    }
    const waiting = slow.acquire(ask());
    await new Promise((r) => setTimeout(r, 300));
    const released = Date.now();
    await holder.release(held[0]);
    const got = await waiting;
    expect(got.ok).toBe(true);
    expect(Date.now() - released).toBeLessThan(3_000);
    for (const l of held.slice(1)) await holder.release(l);
    if (got.ok) await slow.release(got.value);
  });

  it("still serves a waiter through the 250 ms retry when its listening connection is cut", async () => {
    const a = await process("web-h");
    const holder = await process("web-i");
    await a.listen();
    await a.stopListening();
    const held: PermitLease[] = [];
    for (let i = 0; i < 4; i += 1) {
      const r = await holder.acquire(ask());
      if (r.ok) held.push(r.value);
    }
    const waiting = a.acquire(ask());
    await new Promise((r) => setTimeout(r, 300));
    await holder.release(held[0]);
    expect((await waiting).ok).toBe(true);
    for (const l of held.slice(1)) await holder.release(l);
  });

  it("retakes an expired lease and clears its holder (R-14)", async () => {
    const a = await process("web-j");
    const lost = await a.acquire(ask());
    expect(lost.ok).toBe(true);
    await db
      .admin()
      .query(
        "UPDATE document_intake.renderer_permit SET lease_until = clock_timestamp() - interval '1 second' WHERE session_id IS NOT NULL",
      );
    expect(await a.held()).toBe(0);
    const next = await a.acquire(ask());
    expect(next.ok).toBe(true);
    const holders = await db
      .admin()
      .query(
        "SELECT count(*)::int AS n FROM document_intake.renderer_permit WHERE session_id IS NOT NULL",
      );
    expect(holders.rows[0].n).toBe(1);
    if (lost.ok) await a.release(lost.value);
    expect(await a.held()).toBe(1);
    if (next.ok) await a.release(next.value);
  });

  it("counts burst arrivals across processes, each excluding its own row", async () => {
    await process("web-k");
    const a = new PgArrivalLog(pools[0]);
    const counts: number[] = [];
    for (let i = 0; i < 6; i += 1) counts.push(await a.arrive());
    expect(counts.slice(0, 6)).toEqual([0, 1, 2, 3, 4, 5]);
  });
});
