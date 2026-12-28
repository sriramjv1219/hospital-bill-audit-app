// session-privacy code-generation Step 19: feedback-insights' owner schema on the session server
// (security-design sections 3, 7 and 11; NFR7.3, NFR8.5). The owner-schema credentials are read by
// process kind, each refusing the others; the GuardedSessionStore is chosen by profile; the
// consented-record writer reads the closed marker as its last step before the record write, so a
// deletion racing the attempt stores nothing. Synthetic data only; no credential is real.
import type { Result } from "@/contracts/types/errors";
import type { StoreConsentedRecordOutput } from "@/contracts/types/interfaces/units";
import { InMemoryGuardedSessionStore } from "@/contracts/server/store/guardedSessionStore";
import { PgGuardedSessionStore } from "@/contracts/server/store/pgGuardedSessionStore";
import type { PgPoolLike } from "@/contracts/server/store/pgTransaction";
import {
  FI_SESSION_APP_URL_ENV,
  FI_SESSION_MIGRATION_URL_ENV,
  FI_SESSION_WORKER_URL_ENV,
  readFeedbackSessionConfig,
} from "@/units/feedback-insights/session/sessionStoreConfig";
import { feedbackSessionStore } from "@/units/feedback-insights/session/sessionFeedbackStore";
import {
  createFeedbackSessionPool,
  FI_SESSION_POOL_SIZES,
} from "@/units/feedback-insights/store/pg/pool";
import { consentSetup } from "@/tests/unit/feedback-insights/consent/consentHarness";

// A made-up connection string for a throwaway host; nothing connects to it.
const URL_FOR = (role: string, ssl = true) =>
  `postgres://${role}@db.invalid:5432/sessions${ssl ? "?sslmode=verify-full" : ""}`;
const clock = { now: () => Date.UTC(2026, 11, 27, 12) };
const fakePool: PgPoolLike = {
  connect: async () => {
    throw new Error("not used");
  },
};
const reason = <T>(r: Result<T>) => (r.ok ? "ok" : r.error.reason);

describe("owner-schema credentials (security-design section 11)", () => {
  it.each([
    ["app", [FI_SESSION_WORKER_URL_ENV, FI_SESSION_MIGRATION_URL_ENV]],
    ["worker", [FI_SESSION_APP_URL_ENV, FI_SESSION_MIGRATION_URL_ENV]],
    ["migration", [FI_SESSION_APP_URL_ENV, FI_SESSION_WORKER_URL_ENV]],
  ] as const)("the %s process refuses the other two credentials", (kind, refused) => {
    for (const name of refused) {
      const read = readFeedbackSessionConfig({ [name]: URL_FOR("x") }, "launch", kind);
      expect(read.ok).toBe(false);
      expect(reason(read)).toBe(`${name} is not needed by the ${kind} process`);
      expect(reason(read)).not.toContain("db.invalid");
    }
  });

  it("launch needs the process's own credential, and keeps it unlogged in the configuration", () => {
    expect(reason(readFeedbackSessionConfig({}, "launch", "app"))).toBe(
      `${FI_SESSION_APP_URL_ENV} must be set in the launch profile`,
    );
    const read = readFeedbackSessionConfig(
      { [FI_SESSION_APP_URL_ENV]: URL_FOR("session_feedback_insights_app") },
      "launch",
      "app",
    );
    expect(read.ok && read.value).toEqual(
      expect.objectContaining({ process: "app", inMemory: false }),
    );
  });

  it("refuses an unknown process kind", () => {
    expect(readFeedbackSessionConfig({}, "test", "sweep" as never).ok).toBe(false);
  });
});

describe("the guarded store chosen by profile (Q3 A)", () => {
  it.each(["test", "skeleton", "reader-test"] as const)(
    "%s uses the in-memory store with no credential",
    (profile) => {
      const config = readFeedbackSessionConfig({}, profile, "app");
      if (!config.ok) throw new Error(config.error.reason);
      const store = feedbackSessionStore({ config: config.value, clock });
      expect(store.ok && store.value).toBeInstanceOf(InMemoryGuardedSessionStore);
    },
  );

  it("launch uses the PostgreSQL library on session_feedback_insights", () => {
    const config = readFeedbackSessionConfig(
      { [FI_SESSION_WORKER_URL_ENV]: URL_FOR("session_feedback_insights_worker") },
      "launch",
      "worker",
    );
    if (!config.ok) throw new Error(config.error.reason);
    const store = feedbackSessionStore({ config: config.value, clock, pool: fakePool });
    expect(store.ok && store.value).toBeInstanceOf(PgGuardedSessionStore);
    expect(store.ok && store.value.owner).toBe("feedback-insights");
  });

  it("the migration process builds no store outside the in-memory profiles", () => {
    const config = readFeedbackSessionConfig(
      { [FI_SESSION_MIGRATION_URL_ENV]: URL_FOR("session_feedback_insights_migrate") },
      "launch",
      "migration",
    );
    if (!config.ok) throw new Error(config.error.reason);
    expect(feedbackSessionStore({ config: config.value, clock }).ok).toBe(false);
  });

  it("the pool asks for verified TLS outside test, sized 2 for the app and 5 for the worker", async () => {
    expect(FI_SESSION_POOL_SIZES).toEqual({ app: 2, worker: 5 });
    const plain = createFeedbackSessionPool({
      process: "app",
      connectionString: URL_FOR("session_feedback_insights_app", false),
      profile: "launch",
    });
    expect(reason(plain)).toBe("the owner-schema connection must use sslmode=verify-full");
    const made = createFeedbackSessionPool({
      process: "worker",
      connectionString: URL_FOR("session_feedback_insights_worker", false),
      profile: "test",
    });
    expect(made.ok && made.value.options.max).toBe(5);
    if (made.ok) await made.value.end();
    expect(
      createFeedbackSessionPool({ process: "app", connectionString: "not a url", profile: "test" })
        .ok,
    ).toBe(false);
  });
});

describe("the closed check before the record write (security-design section 7)", () => {
  const code = (r: Result<StoreConsentedRecordOutput>) => (r.ok ? "OK" : r.error.code);

  it("reads the closed marker after the token write and before the record write", async () => {
    const t = consentSetup();
    const order: string[] = [];
    const isClosed = t.store.isClosed.bind(t.store);
    jest.spyOn(t.store, "isClosed").mockImplementation(async (...args) => {
      order.push("isClosed");
      return isClosed(...args);
    });
    const insert = t.sessions.token.insertIfAbsentIfOpen.bind(t.sessions.token);
    jest.spyOn(t.sessions.token, "insertIfAbsentIfOpen").mockImplementation(async (...args) => {
      order.push("token");
      return insert(...args);
    });
    t.recordWriter.storeRecord.mockImplementationOnce(async (record, groups) => {
      order.push("record");
      return t.records.storeRecord(record, groups);
    });
    const { sessionId } = t.consentedSession();
    expect(code(await t.writer.storeConsentedRecord(sessionId))).toBe("OK");
    expect(order).toEqual(["token", "isClosed", "record"]);
  });

  it("a deletion that closes the session after the token write stores no record", async () => {
    const t = consentSetup();
    const { sessionId } = t.consentedSession();
    const insert = t.sessions.token.insertIfAbsentIfOpen.bind(t.sessions.token);
    jest.spyOn(t.sessions.token, "insertIfAbsentIfOpen").mockImplementation(async (...args) => {
      const written = await insert(...args);
      // markClosed races the attempt: it lands between the token and the record write. It is
      // closed at the store's own time (Date.now, the harness clock): a fixed instant would let the
      // 24 h marker expire once the real date passes it.
      await t.store.markClosed(sessionId, { now: Date.now() });
      return written;
    });
    expect(code(await t.writer.storeConsentedRecord(sessionId))).toBe("STORE_FAILED");
    expect(t.recordWriter.storeRecord).not.toHaveBeenCalled();
    expect(t.records.allRecords()).toEqual([]);
  });

  it("a failed closed read stores nothing and answers STORE_FAILED", async () => {
    const t = consentSetup();
    const { sessionId } = t.consentedSession();
    jest
      .spyOn(t.store, "isClosed")
      .mockResolvedValue({ ok: false, error: { code: "STORE_UNAVAILABLE", reason: "down" } });
    expect(code(await t.writer.storeConsentedRecord(sessionId))).toBe("STORE_FAILED");
    expect(t.records.allRecords()).toEqual([]);
  });
});
