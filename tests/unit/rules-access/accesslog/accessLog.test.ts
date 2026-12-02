// Step 18 (business logic, Bolt 12): the access-log writer's checks (BR11.5), the audit relay
// catching up after a pause, the retention job and the rate limits (NFR7.8, NFR7.11). Synthetic data only.
import type { StaffId } from "@/contracts/types/ids";
import { fail, okVoid } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { clearLogValueValidators } from "@/contracts/server/log/logger";
import {
  AccessLogWriter,
  checkEntry,
  registerAccessLogLabels,
  type EntryInput,
} from "@/units/rules-access/accesslog/entries";
import { RateLimiter } from "@/units/rules-access/accesslog/rateLimit";
import { AuditRelay, LOG_AUDIT_SINK, type AuditSink } from "@/units/rules-access/accesslog/relay";
import { RetentionJob } from "@/units/rules-access/accesslog/retention";
import type { AccessLogEntry } from "@/units/rules-access/model/access";
import { InMemoryAccessStore } from "@/units/rules-access/store/memoryAccessStore";
import { captureLogs } from "../../contracts/harness/logCapture";
import { clock, NOW } from "../helpers";

const STAFF = newId("StaffId") as StaffId;
const base: EntryInput = {
  staffId: STAFF,
  action: "read",
  targetType: "test-bill",
  outcome: "allowed",
  channel: "web",
};

describe("access-log entries (BR11.5)", () => {
  it("accepts IDs of non-session kinds and, for an export, a snapshot label", () => {
    for (const targetId of [
      newId("TestBillId"),
      newId("StaffId"),
      newId("StaffSessionId"),
      newId("ChangeId"),
      "chk_nppa-ceiling",
    ]) {
      expect(checkEntry({ ...base, targetId })).toEqual({ ok: true, value: undefined });
    }
    expect(
      checkEntry({
        ...base,
        action: "export",
        targetType: "rule-snapshot",
        targetId: "14.2026-04-01",
      }).ok,
    ).toBe(true);
  });

  it("refuses free text, a family session's IDs, a label outside an export, and over 80 characters", () => {
    for (const targetId of [
      "Ramesh's bill",
      newId("SessionId"),
      newId("CaseId"),
      "14.2026-04-01",
      `tbl_${"a".repeat(80)}`,
    ]) {
      expect(checkEntry({ ...base, targetId })).toMatchObject({
        ok: false,
        error: { code: "VALIDATION_FAILED", reason: "targetId" },
      });
    }
  });

  it("refuses a target where the action allows none, and words off the fixed lists", () => {
    expect(
      checkEntry({ ...base, action: "sign-in-refused", targetId: newId("StaffSessionId") }).ok,
    ).toBe(false);
    expect(checkEntry({ ...base, targetType: "access-log", targetId: newId("StaffId") }).ok).toBe(
      false,
    );
    expect(checkEntry({ ...base, action: "delete" as never }).ok).toBe(false);
    expect(checkEntry({ ...base, targetType: "family-case" as never }).ok).toBe(false);
    expect(checkEntry({ ...base, channel: "email" as never }).ok).toBe(false);
  });

  it("writes at the server's clock in UTC with a fresh ID, and writes nothing for a refused entry", async () => {
    const store = new InMemoryAccessStore();
    const writer = new AccessLogWriter(store, () => NOW);
    const written = await writer.write({ ...base, targetId: newId("TestBillId") });
    expect(written).toMatchObject({
      ok: true,
      value: { at: NOW.toISOString(), accessLogId: expect.stringMatching(/^alg_/) },
    });
    expect((await writer.write({ ...base, targetId: "free text" })).ok).toBe(false);
    expect(store.dumpLog()).toHaveLength(1);
  });
});

describe("the audit relay (security-design.md section 5)", () => {
  async function filled(count: number) {
    const c = clock();
    const store = new InMemoryAccessStore(c.now);
    const writer = new AccessLogWriter(store, c.now);
    for (let i = 0; i < count; i += 1) {
      c.advance(1);
      await writer.write({ ...base, targetId: newId("TestBillId") });
    }
    return { store, c };
  }

  it("sends every unsent copy once and marks it sent; a second run sends nothing", async () => {
    const { store } = await filled(3);
    const sent: AccessLogEntry[] = [];
    const sink: AuditSink = { send: async (e) => (sent.push(...e), okVoid()) };
    const relay = new AuditRelay(store, sink);
    expect(await relay.run()).toEqual({ ok: true, value: { processed: 3 } });
    expect(await relay.run()).toEqual({ ok: true, value: { processed: 0 } });
    expect(sent.map((e) => e.accessLogId)).toEqual(store.dumpLog().map((e) => e.accessLogId));
  });

  it("keeps copies unsent while the logging service refuses, then catches up after the pause", async () => {
    const { store } = await filled(450);
    let refusing = true;
    const sent: AccessLogEntry[] = [];
    const sink: AuditSink = {
      send: async (e) =>
        refusing ? fail("SERVICE_UNAVAILABLE", "down") : (sent.push(...e), okVoid()),
    };
    const relay = new AuditRelay(store, sink);
    expect(await relay.run()).toMatchObject({ ok: false });
    expect(await store.pendingOutbox(1000)).toMatchObject({ ok: true, value: { length: 450 } });
    refusing = false;
    expect(await relay.run()).toEqual({ ok: true, value: { processed: 450 } });
    expect(new Set(sent.map((e) => e.accessLogId)).size).toBe(450);
    expect(await store.oldestUnsentAgeMs(NOW.toISOString())).toEqual({ ok: true, value: 0 });
  });

  it("is a ScheduledJob the contracts runner accepts (60 s, named for its log step)", () => {
    const relay = new AuditRelay(new InMemoryAccessStore());
    expect([relay.name, relay.intervalSeconds]).toEqual(["access-log-relay", 60]);
    const retention = new RetentionJob(new InMemoryAccessStore());
    expect([retention.name, retention.intervalSeconds]).toEqual(["access-log-retention", 86_400]);
  });

  it("copies each entry as an accesslog.entry event with only its allow-listed fields", async () => {
    clearLogValueValidators();
    registerAccessLogLabels();
    const { store } = await filled(1);
    const entry = store.dumpLog()[0];
    const logs = captureLogs();
    try {
      await new AuditRelay(store, LOG_AUDIT_SINK).run();
    } finally {
      logs.stop();
    }
    const line = logs.lines().find((l) => l.event === "accesslog.entry");
    expect(line).toEqual({
      level: "info",
      time: expect.any(String),
      event: "accesslog.entry",
      accessLogId: entry.accessLogId,
      staffId: STAFF,
      entryAt: entry.at,
      accessAction: "read",
      accessTargetType: "test-bill",
      accessTargetId: entry.targetId,
      accessOutcome: "allowed",
      accessChannel: "web",
    });
  });
});

describe("the retention job (NFR7.8)", () => {
  it("removes only sent entries older than 180 days and logs its run", async () => {
    const store = new InMemoryAccessStore(() => NOW);
    const old = {
      accessLogId: newId("AccessLogId"),
      at: new Date(NOW.getTime() - 181 * 86_400_000).toISOString(),
      action: "read",
      targetType: "test-bill",
      outcome: "allowed",
      channel: "web",
    } as AccessLogEntry;
    const recent = {
      ...old,
      accessLogId: newId("AccessLogId"),
      at: new Date(NOW.getTime() - 10 * 86_400_000).toISOString(),
    };
    store.seedLog(old, true);
    store.seedLog(recent, true);
    const logs = captureLogs();
    let run;
    try {
      run = await new RetentionJob(store).run();
    } finally {
      logs.stop();
    }
    expect(run).toEqual({ ok: true, value: { processed: 2 } });
    expect(store.dumpLog().map((e) => e.accessLogId)).toEqual([recent.accessLogId]);
    expect(logs.lines().find((l) => l.event === "accesslog.retention")).toMatchObject({
      step: "access-log-retention",
      count: 1,
    });
  });

  it("answers the store's failure", async () => {
    const store = new InMemoryAccessStore();
    store.down = true;
    expect(await new RetentionJob(store).run()).toMatchObject({
      ok: false,
      error: { code: "STORE_UNAVAILABLE" },
    });
  });
});

describe("rate limits (NFR7.11)", () => {
  const key = Buffer.alloc(32, 3);

  it("allows 10 sign-in requests a minute per address, then refuses, and starts again next minute", async () => {
    const c = clock(new Date("2026-12-02T06:00:00.000Z"));
    const limiter = new RateLimiter(new InMemoryAccessStore(), key, c.now);
    for (let i = 1; i <= 10; i += 1)
      expect(await limiter.hit("sign-in", "203.0.113.5")).toEqual({
        ok: true,
        value: { allowed: true, count: i },
      });
    expect(await limiter.hit("sign-in", "203.0.113.5")).toMatchObject({
      ok: true,
      value: { allowed: false },
    });
    expect(await limiter.hit("sign-in", "203.0.113.6")).toMatchObject({
      ok: true,
      value: { allowed: true },
    });
    c.advance(60_000);
    expect(await limiter.hit("sign-in", "203.0.113.5")).toMatchObject({
      ok: true,
      value: { allowed: true, count: 1 },
    });
  });

  it("allows 120 API requests a minute per session", async () => {
    const limiter = new RateLimiter(new InMemoryAccessStore(), key, () => NOW);
    let last;
    for (let i = 0; i < 121; i += 1) last = await limiter.hit("api", "sts_SyntheticSession000001");
    expect(last).toMatchObject({ ok: true, value: { allowed: false, count: 121 } });
  });

  it("keys counters by a keyed hash, never the raw address, and refuses when the store is down", async () => {
    const store = new InMemoryAccessStore();
    const limiter = new RateLimiter(store, key);
    const k = limiter.keyOf("sign-in", "203.0.113.5");
    expect(k).toMatch(/^sign-in:[0-9a-f]{32}$/);
    expect(k).not.toContain("203");
    expect(new RateLimiter(store, Buffer.alloc(32, 4)).keyOf("sign-in", "203.0.113.5")).not.toBe(k);
    store.down = true;
    expect(await limiter.hit("api", "x")).toMatchObject({
      ok: false,
      error: { code: "STORE_UNAVAILABLE" },
    });
  });
});
