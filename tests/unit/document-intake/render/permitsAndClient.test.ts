// Permit and client tests (code-generation Step 14) against the in-memory permits and a fake
// renderer transport. Synthetic bytes only.
import type { FileId, SessionId } from "@/contracts/types/ids";
import { InMemoryByteStore } from "@/units/document-intake/files/inMemoryByteStore";
import { originalKey, partKey } from "@/units/document-intake/files/keys";
import { IntakeRendererClient, type CutRequest } from "@/units/document-intake/render/intakeClient";
import {
  BUSY_QUEUE_FULL,
  BUSY_WAIT,
  DEAD_TICKET_MS,
  InMemoryPermits,
  mayTake,
  PERMIT_LEASE_MS,
  type PermitRow,
  type TicketRow,
} from "@/units/document-intake/render/permits";
import { burstLabel, InMemoryArrivalLog } from "@/units/document-intake/telemetry/burst";
import { answerBytes, FakeClock, FakeTransport, type FakeRun } from "./fakeRenderer";

const session = (c: string) => `ses_${c.repeat(22)}` as SessionId;
const file = (c: string) => `fil_${c.repeat(22)}` as FileId;
const REQUEST_ID = `req_${"R".repeat(22)}`;

describe("renderer permits (scalability-design section 2)", () => {
  it("never holds more than 4 permits and frees one on release", async () => {
    const clock = new FakeClock();
    const permits = new InMemoryPermits(clock, clock.sleep);
    const leases = await Promise.all(
      ["A", "B", "C", "D"].map((c) => permits.acquire({ sessionId: session(c), fileId: file(c) })),
    );
    expect(leases.every((l) => l.ok)).toBe(true);
    expect(await permits.held()).toBe(4);
    const fifth = permits.acquire({ sessionId: session("E"), fileId: file("E") });
    await new Promise((r) => setImmediate(r));
    expect(await permits.held()).toBe(4);
    if (leases[0].ok) await permits.release(leases[0].value);
    const got = await fifth;
    expect(got.ok && got.value.slot).toBe(leases[0].ok && leases[0].value.slot);
    expect(await permits.held()).toBe(4);
  });

  it("never gives one session two permits; its second wait ends busy after 10 s", async () => {
    const clock = new FakeClock();
    const permits = new InMemoryPermits(clock, clock.sleep);
    const first = await permits.acquire({ sessionId: session("A"), fileId: file("A") });
    const start = clock.now();
    const second = await permits.acquire({ sessionId: session("A"), fileId: file("B") });
    expect(first.ok).toBe(true);
    expect(second.ok ? "ok" : second.error.reason).toBe(BUSY_WAIT);
    expect(clock.now() - start).toBeGreaterThanOrEqual(10_000);
    expect(permits.tickets).toHaveLength(0);
    expect(await permits.held()).toBe(1);
  });

  it("lets a waiter pass an older ticket whose session already holds a permit (R-11)", async () => {
    const clock = new FakeClock();
    const permits = new InMemoryPermits(clock, clock.sleep);
    await permits.acquire({ sessionId: session("A"), fileId: file("A") });
    const aSecond = permits.acquire({ sessionId: session("A"), fileId: file("B") });
    await new Promise((r) => setImmediate(r));
    const b = await permits.acquire({ sessionId: session("B"), fileId: file("C") });
    expect(b.ok).toBe(true);
    expect((await aSecond).ok).toBe(false);
  });

  it("keeps arrival order: an older live ticket of a session with no permit blocks a younger one", () => {
    const now = 100_000;
    const permits: PermitRow[] = [{ slot: 1, leaseUntil: -Infinity }];
    const older: TicketRow = {
      ticketId: 1,
      sessionId: session("A"),
      fileId: file("A"),
      processId: "p",
      arrivedAt: now - 1000,
    };
    const mine: TicketRow = {
      ticketId: 2,
      sessionId: session("B"),
      fileId: file("B"),
      processId: "p",
      arrivedAt: now,
    };
    expect(mayTake(mine, permits, [older, mine], now)).toBe(false);
    expect(mayTake(older, permits, [older, mine], now)).toBe(true);
  });

  it("skips a dead ticket once it is 15 s old", () => {
    const now = 100_000;
    const dead: TicketRow = {
      ticketId: 1,
      sessionId: session("A"),
      fileId: file("A"),
      processId: "gone",
      arrivedAt: now - DEAD_TICKET_MS,
    };
    const mine: TicketRow = {
      ticketId: 2,
      sessionId: session("B"),
      fileId: file("B"),
      processId: "p",
      arrivedAt: now,
    };
    expect(mayTake(mine, [{ slot: 1, leaseUntil: -Infinity }], [dead, mine], now)).toBe(true);
    const almost = { ...dead, arrivedAt: now - DEAD_TICKET_MS + 1 };
    expect(mayTake(mine, [{ slot: 1, leaseUntil: -Infinity }], [almost, mine], now)).toBe(false);
  });

  it("refuses the 11th waiter at once with queue-full", async () => {
    const clock = new FakeClock();
    const permits = new InMemoryPermits(clock, clock.sleep, 0);
    for (let i = 0; i < 10; i += 1) {
      await permits.addTicket(session(String.fromCharCode(65 + i)), file("X"), clock.now());
    }
    const before = clock.now();
    const eleventh = await permits.acquire({ sessionId: session("Z"), fileId: file("Z") });
    expect(eleventh.ok ? "ok" : eleventh.error.reason).toBe(BUSY_QUEUE_FULL);
    expect(clock.now()).toBe(before);
  });

  it("retakes an expired lease and clears the old holder (R-14)", async () => {
    const clock = new FakeClock();
    const permits = new InMemoryPermits(clock, clock.sleep, 1);
    const first = await permits.acquire({ sessionId: session("A"), fileId: file("A") });
    clock.time += PERMIT_LEASE_MS + 1;
    expect(await permits.held()).toBe(0);
    const second = await permits.acquire({ sessionId: session("B"), fileId: file("B") });
    expect(second.ok && second.value.slot).toBe(1);
    expect(permits.rows[0]).toMatchObject({ sessionId: session("B"), fileId: file("B") });
    // The first holder's late release changes nothing.
    if (first.ok) await permits.release(first.value);
    expect(permits.rows[0].sessionId).toBe(session("B"));
    if (second.ok) await permits.release(second.value);
    expect(permits.rows[0]).toEqual({ slot: 1, leaseUntil: -Infinity });
  });
});

describe("burst label (R-12, R-09)", () => {
  it("is no at 4 earlier arrivals and yes at 5, its own arrival excluded", async () => {
    const clock = new FakeClock();
    const log = new InMemoryArrivalLog(clock);
    const counts: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      counts.push(await log.arrive());
      clock.time += 1000;
    }
    expect(counts).toEqual([0, 1, 2, 3, 4, 5]);
    expect(burstLabel(counts[4])).toBe("no");
    expect(burstLabel(counts[5])).toBe("yes");
    clock.time += 10_001;
    expect(await log.arrive()).toBe(0);
  });
});

describe("intake renderer client (LC-6)", () => {
  const S = session("S");
  const F = file("F");
  const original = Uint8Array.from({ length: 300_000 }, (_, i) => i % 251);

  function setUp(
    script: (run: number) => FakeRun,
    options: { workingLimitMs?: number; permits?: number } = {},
  ) {
    const clock = new FakeClock();
    const permits = new InMemoryPermits(clock, clock.sleep, options.permits ?? 4);
    const bytes = new InMemoryByteStore();
    bytes.objects.set(originalKey(S, F), original);
    const transport = new FakeTransport((run) => script(run));
    const client = new IntakeRendererClient({
      permits,
      transport,
      bytes,
      clock,
      sleep: clock.sleep,
      workingLimitMs: options.workingLimitMs ?? 200,
    });
    const request = (password?: string): CutRequest => ({
      sessionId: S,
      fileId: F,
      requestId: REQUEST_ID,
      mode: "intake-cut",
      maxPages: 60,
      originalKey: originalKey(S, F),
      partKey: (k) => partKey(S, F, 1, k),
      password: password === undefined ? undefined : new TextEncoder().encode(password),
    });
    return { clock, permits, bytes, transport, client, request };
  }

  const good = () =>
    answerBytes(
      { requestId: REQUEST_ID, outcome: "ok", format: "pdf", pageCount: 2, encrypted: false },
      "FINAL BILL synthetic",
      [new Uint8Array(1000).fill(1), new Uint8Array(2000).fill(2)],
    );

  it("streams the original in, writes the parts as they arrive, and gives the permit back", async () => {
    const { client, request, bytes, transport, permits } = setUp(() => ({ answer: good() }));
    const cut = await client.cut(request());
    expect(cut.ok && cut.value.outcome).toMatchObject({
      kind: "ok",
      pageCount: 2,
      text: "FINAL BILL synthetic",
    });
    expect(cut.ok && cut.value.runs).toBe(1);
    expect(transport.seen[0].file).toEqual(original);
    expect(transport.seen[0].header).toEqual({
      requestId: REQUEST_ID,
      mode: "intake-cut",
      maxPages: 60,
    });
    expect(bytes.objects.get(partKey(S, F, 1, 1))?.byteLength).toBe(1000);
    expect(bytes.objects.get(partKey(S, F, 1, 2))?.byteLength).toBe(2000);
    expect(await permits.held()).toBe(0);
  });

  it("sends the password only after the header and overwrites the caller's buffer", async () => {
    const { client, request, transport } = setUp(() => ({
      answer: answerBytes({ requestId: REQUEST_ID, outcome: "wrong-password" }),
    }));
    const req = request("synthetic-secret");
    const cut = await client.cut(req);
    expect(cut.ok && cut.value.outcome.kind).toBe("wrong-password");
    expect(transport.seen[0].password).toBe("synthetic-secret");
    expect([...req.password!].every((b) => b === 0)).toBe(true);
  });

  it("kills a run at its working limit and retries once in a fresh renderer on the same permit", async () => {
    const { client, request, transport, permits } = setUp((run) =>
      run === 1 ? { hang: true } : { answer: good() },
    );
    const acquire = jest.spyOn(permits, "acquire");
    const cut = await client.cut(request("again"));
    expect(cut.ok && cut.value.runs).toBe(2);
    expect(cut.ok && cut.value.outcome.kind).toBe("ok");
    expect(transport.opened).toBe(2);
    expect(transport.killed).toBe(1);
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(transport.seen[1].password).toBe("again");
  });

  it("answers timeout after a second breach, and memory after two memory breaches", async () => {
    const slow = setUp(() => ({ hang: true }));
    const cut = await slow.client.cut(slow.request());
    expect(cut.ok && [cut.value.outcome.kind, cut.value.runs]).toEqual(["timeout", 2]);
    const heavy = setUp(() => ({ memory: true }));
    const cut2 = await heavy.client.cut(heavy.request());
    expect(cut2.ok && [cut2.value.outcome.kind, cut2.value.runs]).toEqual(["memory", 2]);
    expect(await heavy.permits.held()).toBe(0);
  });

  it("stops a cut 80 s after its permit was taken (R-14)", async () => {
    const ctx = setUp((run) => {
      if (run === 1) ctx.clock.time += 79_950;
      return { hang: true };
    });
    const cut = await ctx.client.cut(ctx.request());
    expect(cut.ok && cut.value.stopped).toBe(true);
    expect(cut.ok && cut.value.outcome.kind).toBe("timeout");
    expect(ctx.transport.opened).toBeLessThanOrEqual(2);
    expect(await ctx.permits.held()).toBe(0);
  });

  it.each([
    [
      "another request ID",
      () =>
        answerBytes({ requestId: `req_${"Z".repeat(22)}`, outcome: "ok", pageCount: 1 }, "", [
          new Uint8Array(5),
        ]),
    ],
    ["bytes after the last part", () => [...good(), Uint8Array.of(1)]],
    [
      "a part shorter than announced",
      () =>
        good()
          .slice(0, 3)
          .concat([new Uint8Array(10)]),
    ],
    ["no header line", () => [new Uint8Array(20_000).fill(65)]],
    [
      "text that is not UTF-8",
      () =>
        answerBytes({ requestId: REQUEST_ID, outcome: "damaged", textLength: 2 }, "")
          .slice(0, 1)
          .concat([Uint8Array.of(0xff, 0xfe)]),
    ],
  ])("treats %s as damaged and deletes any part written", async (_name, build) => {
    const { client, request, bytes, permits } = setUp(() => ({ answer: build() }));
    const cut = await client.cut(request());
    expect(cut.ok && cut.value.outcome.kind).toBe("damaged");
    expect([...bytes.objects.keys()].filter((k) => k.includes("/a1/"))).toEqual([]);
    expect(await permits.held()).toBe(0);
  });

  it("treats a renderer that crashes after a good answer as damaged", async () => {
    const { client, request, bytes } = setUp(() => ({ answer: good(), end: "crashed" }));
    const cut = await client.cut(request());
    expect(cut.ok && cut.value.outcome.kind).toBe("damaged");
    expect(bytes.objects.has(partKey(S, F, 1, 1))).toBe(false);
  });

  it("passes too-many-pages and encrypted through with no parts", async () => {
    const many = setUp(() => ({
      answer: answerBytes({ requestId: REQUEST_ID, outcome: "too-many-pages", pageCount: 61 }),
    }));
    const cut = await many.client.cut(many.request());
    expect(cut.ok && cut.value.outcome).toEqual({ kind: "too-many-pages", pageCount: 61 });
    const locked = setUp(() => ({
      answer: answerBytes({ requestId: REQUEST_ID, outcome: "encrypted", format: "pdf" }),
    }));
    const cut2 = await locked.client.cut(locked.request());
    expect(cut2.ok && cut2.value.outcome.kind).toBe("encrypted");
  });

  it("answers store-error and gives the permit back when the original cannot be read or a part cannot be stored", async () => {
    const missing = setUp(() => ({ answer: good() }));
    missing.bytes.objects.delete(originalKey(S, F));
    const cut = await missing.client.cut(missing.request());
    expect(cut.ok && cut.value.outcome.kind).toBe("store-error");
    expect(await missing.permits.held()).toBe(0);
    const full = setUp(() => ({ answer: good() }));
    jest
      .spyOn(full.bytes, "putStream")
      .mockResolvedValue({ ok: false, error: { code: "STORE_UNAVAILABLE", reason: "x" } });
    const cut2 = await full.client.cut(full.request());
    expect(cut2.ok && cut2.value.outcome.kind).toBe("store-error");
    expect(await full.permits.held()).toBe(0);
  });

  it("answers store-error when the original stream fails part-way", async () => {
    const broken = setUp(() => ({ answer: good() }));
    jest.spyOn(broken.bytes, "getStream").mockResolvedValue({
      ok: true,
      value: {
        found: true,
        value: (async function* () {
          yield new Uint8Array(4);
          throw new Error("connection reset");
        })(),
      },
    });
    const cut = await broken.client.cut(broken.request());
    expect(cut.ok && cut.value.outcome.kind).toBe("store-error");
    expect(await broken.permits.held()).toBe(0);
  });

  it("runs the start step once the permit is held, and answers its failure without a renderer", async () => {
    const started = setUp(() => ({ answer: good() }));
    const order: string[] = [];
    const ok1 = await started.client.cut({
      ...started.request(),
      start: async () => {
        order.push(`start:${await started.permits.held()}`);
        return { ok: true, value: undefined };
      },
    });
    expect(ok1.ok && ok1.value.outcome.kind).toBe("ok");
    expect(order).toEqual(["start:1"]);
    const refused = setUp(() => ({ answer: good() }));
    const no = await refused.client.cut({
      ...refused.request(),
      start: async () => ({
        ok: false,
        error: { code: "STORE_UNAVAILABLE", reason: "cut started elsewhere" },
      }),
    });
    expect(no).toEqual({
      ok: false,
      error: { code: "STORE_UNAVAILABLE", reason: "cut started elsewhere" },
    });
    expect(refused.transport.opened).toBe(0);
    expect(await refused.permits.held()).toBe(0);
  });

  it("passes a busy permit wait on, overwriting the password, and starts no renderer", async () => {
    const { client, request, transport } = setUp(() => ({ answer: good() }), { permits: 0 });
    const req = request("secret");
    const cut = await client.cut(req);
    expect(cut.ok ? "ok" : cut.error.reason).toBe(BUSY_WAIT);
    expect(transport.opened).toBe(0);
    expect([...req.password!].every((b) => b === 0)).toBe(true);
  });
});
