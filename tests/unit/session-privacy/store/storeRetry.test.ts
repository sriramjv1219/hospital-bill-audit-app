// Code-generation review-01 R-03: the session store's retry policy (NFR3.2; reliability-design
// section 2). Every PostgreSQL store call runs under `STORE_POLICY`: 5 s per attempt, capped by the
// caller's deadline, up to 3 retries at 100, 200 and 400 ms, a retry made only when its wait and a
// full attempt still fit, and once-only writes never repeated after a lost COMMIT answer. A fake
// `pg` pool, no database; synthetic values only.
import { Deadline, type DeadlineClock } from "@/contracts/server/deadline";
import { STORE_POLICY } from "@/contracts/server/retry/policies";
import type { PgClientLike, PgPoolLike } from "@/contracts/server/store/pgTransaction";
import { newId } from "@/contracts/server/ids/newId";
import { PgSessionStore } from "@/units/session-privacy/store/pg/pgStore";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";

/** How one attempt (one `connect`) behaves: a connection error, or answers per statement. */
type AttemptScript =
  { readonly connectError: Error } | { readonly answer?: (text: string) => unknown[] | Error };

interface Sent {
  readonly attempt: number;
  readonly text: string;
  readonly values: readonly unknown[];
}

/** A fake pool: attempt n follows `scripts[n]` (the last one repeats). */
function scriptedPool(scripts: readonly AttemptScript[]) {
  const sent: Sent[] = [];
  let connects = 0;
  const pool: PgPoolLike = {
    async connect() {
      const attempt = connects;
      connects += 1;
      const script = scripts[Math.min(attempt, scripts.length - 1)]!;
      if ("connectError" in script) throw script.connectError;
      const client: PgClientLike = {
        async query(text: string, values: readonly unknown[] = []) {
          sent.push({ attempt, text, values });
          if (text.includes("server_version_num")) return { rows: [{ v: 180_000 }], rowCount: 1 };
          const answer = script.answer?.(text) ?? [];
          if (answer instanceof Error) throw answer;
          return { rows: answer, rowCount: answer.length };
        },
        release: () => undefined,
      };
      return client;
    },
  };
  return { pool, sent, connects: () => connects };
}

const poolWait = () => new Error("timeout exceeded when trying to connect");
const lostConnection = () =>
  Object.assign(new Error("Connection terminated unexpectedly"), { code: "08006" });
const cancelled = () =>
  Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });

/** A clock moved by hand, and a sleep that records each wait and moves that clock. */
function handTime(start = 1_000_000) {
  let now = start;
  const clock: DeadlineClock = { now: () => now };
  const waits: number[] = [];
  const sleep = async (ms: number) => {
    waits.push(ms);
    now += ms;
  };
  return { clock, sleep, waits, advance: (ms: number) => (now += ms) };
}

function storeOn(pool: PgPoolLike, sleep: (ms: number) => Promise<void>) {
  return new PgSessionStore({ pool: { role: "session_privacy_app", pool }, sleep });
}

const limitsSent = (sent: readonly Sent[], setting: string) =>
  sent.filter((s) => s.text.includes(`set_config('${setting}'`)).map((s) => Number(s.values[0]));

let logs: CapturedLogs;
beforeEach(() => (logs = captureLogs()));
afterEach(() => logs.stop());

describe("the session store's retry policy (NFR3.2; review-01 R-03)", () => {
  it("is STORE_POLICY: 5 s per attempt, 3 retries at 100, 200 and 400 ms, STORE_UNAVAILABLE last", () => {
    expect(STORE_POLICY).toMatchObject({
      attemptTimeoutMs: 5_000,
      retries: 3,
      backoffMs: [100, 200, 400],
      retryOn: ["STORE_UNAVAILABLE"],
      finalCode: "STORE_UNAVAILABLE",
    });
  });

  it("one transient failure (a 50 ms pool wait) then success: answered after one 100 ms retry", async () => {
    const t = handTime();
    const fake = scriptedPool([{ connectError: poolWait() }, {}]);
    const store = storeOn(fake.pool, t.sleep);
    const read = await store.readSession(newId("SessionId"));
    expect(read).toEqual({ ok: true, value: undefined });
    expect(fake.connects()).toBe(2);
    expect(t.waits).toEqual([100]);
    const retried = logs.lines().filter((l) => l.event === "retry.attempt-failed");
    expect(retried).toEqual([
      expect.objectContaining({ step: "store-call", code: "STORE_UNAVAILABLE", count: 1 }),
    ]);
  });

  it("a dropped connection during a write's statement is rolled back, so even a counter is retried", async () => {
    const t = handTime();
    const fake = scriptedPool([
      { answer: (text) => (text.startsWith("INSERT") ? lostConnection() : []) },
      { answer: (text) => (text.startsWith("INSERT") ? [{ count: 1 }] : []) },
    ]);
    const store = storeOn(fake.pool, t.sleep);
    const counted = await store.countRate(newId("SessionId"), Date.UTC(2026, 11, 28, 9));
    expect(counted).toEqual({ ok: true, value: 1 });
    // The first INSERT was never committed; the count is applied once, by the second attempt.
    expect(fake.sent.filter((s) => s.text === "COMMIT").map((s) => s.attempt)).toEqual([1]);
  });

  it("exhausted retries answer STORE_UNAVAILABLE after 4 attempts and the 100, 200, 400 ms waits", async () => {
    const t = handTime();
    const fake = scriptedPool([{ connectError: poolWait() }]);
    const store = storeOn(fake.pool, t.sleep);
    const read = await store.readSession(newId("SessionId"));
    expect(read.ok ? "" : read.error.code).toBe("STORE_UNAVAILABLE");
    expect(fake.connects()).toBe(4);
    expect(t.waits).toEqual([100, 200, 400]);
    const counts = logs
      .lines()
      .filter((l) => l.event === "retry.attempt-failed")
      .map((l) => l.count);
    expect(counts).toEqual([1, 2, 3, 4]);
  });

  it("caps each attempt at 5 s under a longer deadline: no statement limit above 5,000 ms", async () => {
    const t = handTime();
    const fake = scriptedPool([
      { answer: (text) => (text.startsWith("SELECT s.session_id") ? cancelled() : []) },
      {},
    ]);
    const store = storeOn(fake.pool, t.sleep);
    const deadline = Deadline.after(10_000, { clock: t.clock });
    const read = await store.readSession(newId("SessionId"), { deadline });
    expect(read.ok).toBe(true);
    const statementLimits = limitsSent(fake.sent, "statement_timeout");
    const transactionLimits = limitsSent(fake.sent, "transaction_timeout");
    expect(statementLimits.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...statementLimits, ...transactionLimits)).toBeLessThanOrEqual(5_000);
    expect(statementLimits[0]).toBe(5_000);
  });

  it("caps an attempt by the time left below 5 s, and makes no retry that would not fit", async () => {
    const t = handTime();
    const fake = scriptedPool([{ connectError: poolWait() }]);
    const store = storeOn(fake.pool, t.sleep);
    const deadline = Deadline.after(3_000, { clock: t.clock });
    const read = await store.readSession(newId("SessionId"), { deadline });
    expect(read.ok ? "" : read.error.code).toBe("STORE_UNAVAILABLE");
    // 100 ms plus a full 5 s attempt does not fit in 3 s: one attempt only.
    expect(fake.connects()).toBe(1);
    expect(t.waits).toEqual([]);
    const ok = scriptedPool([{}]);
    await storeOn(ok.pool, t.sleep).readSession(newId("SessionId"), {
      deadline: Deadline.after(3_000, { clock: t.clock }),
    });
    expect(limitsSent(ok.sent, "statement_timeout")[0]).toBe(3_000);
  });

  it("never repeats a once-only write after a lost COMMIT answer: counters, claims, attempt counts", async () => {
    const t = handTime();
    const commitLost = () =>
      scriptedPool([
        {
          answer: (text) =>
            text === "COMMIT"
              ? lostConnection()
              : text.startsWith("INSERT") || text.startsWith("UPDATE")
                ? [{ count: 1, attempts: 1, ending_claim_token: 1, session_id: "x" }]
                : [],
        },
        { answer: () => [{ count: 1, attempts: 1, ending_claim_token: 1, session_id: "x" }] },
      ]);
    const sessionId = newId("SessionId");
    const now = Date.UTC(2026, 11, 28, 9);
    const claim = { sessionId, token: 3 };
    const writes = [
      (s: PgSessionStore) => s.countRate(sessionId, now),
      (s: PgSessionStore) => s.addCall(now, false),
      (s: PgSessionStore) => s.addStart(now),
      (s: PgSessionStore) => s.claimForRequest(sessionId, { now, until: now + 120_000 }),
      (s: PgSessionStore) =>
        s.countRecordAttempt(claim, { now, renewUntil: now + 120_000, maxAttempts: 4 }),
      (s: PgSessionStore) =>
        s.countOwnerAttempt(claim, "feedback-insights", { now, renewUntil: now + 120_000 }),
      (s: PgSessionStore) => s.markEnding(sessionId, { reason: "idle", now }),
    ];
    for (const write of writes) {
      const fake = commitLost();
      const answer = await write(storeOn(fake.pool, t.sleep));
      expect(answer.ok ? "" : answer.error.code).toBe("STORE_UNAVAILABLE");
      expect(fake.connects()).toBe(1);
    }
  });

  it("repeats a repeat-safe call after a lost COMMIT answer", async () => {
    const t = handTime();
    const fake = scriptedPool([
      { answer: (text) => (text === "COMMIT" ? lostConnection() : []) },
      { answer: (text) => (text.startsWith("UPDATE") ? [{ owners_confirmed: ["x"] }] : []) },
    ]);
    const confirmed = await storeOn(fake.pool, t.sleep).confirmOwner(
      newId("SessionId"),
      "feedback-insights",
    );
    expect(confirmed.ok).toBe(true);
    expect(fake.connects()).toBe(2);
  });

  it("does not retry a failure the policy does not retry (INTERNAL), and logs no value", async () => {
    const t = handTime();
    const denied = Object.assign(new Error("permission denied for table session"), {
      code: "42501",
    });
    const fake = scriptedPool([{ answer: (text) => (text.startsWith("SELECT s.") ? denied : []) }]);
    const sessionId = newId("SessionId");
    const read = await storeOn(fake.pool, t.sleep).readSession(sessionId);
    expect(read.ok ? "" : read.error.code).toBe("INTERNAL");
    expect(fake.connects()).toBe(1);
    expect(logs.raw()).not.toContain(sessionId);
    expect(logs.raw()).not.toContain("permission denied");
  });
});
