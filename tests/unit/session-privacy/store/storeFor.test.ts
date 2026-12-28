// Step 25: the store a process uses, by profile (Q3 A). No connection is opened: a pool connects on
// first use only. The connection strings are made-up test values for an unreachable host.
import { systemClock } from "@/units/session-privacy/boundary";
import { readSessionPrivacyConfig } from "@/units/session-privacy/config";
import { sessionStoreFor, usesInMemoryStore } from "@/units/session-privacy";
import { sessionPrivacySettings } from "@/units/session-privacy/settings";
import { InMemorySessionStore } from "@/units/session-privacy/store/inMemoryStore";
import { PgSessionStore } from "@/units/session-privacy/store/pg/pgStore";

const options = { clock: systemClock, settings: sessionPrivacySettings(1) };
const URL_ = "postgres://session_privacy_app@db.test.invalid/hbc?sslmode=verify-full";

describe("sessionStoreFor", () => {
  it("gives the in-memory store in test, skeleton and reader-test", () => {
    for (const profile of ["test", "skeleton", "reader-test"] as const) {
      expect(usesInMemoryStore(profile)).toBe(true);
      const config = readSessionPrivacyConfig({}, profile, "app");
      if (!config.ok) throw new Error("config");
      const store = sessionStoreFor(config.value, options);
      expect(store.ok && store.value).toBeInstanceOf(InMemorySessionStore);
    }
  });

  it("gives the PostgreSQL store in launch, never the in-memory one", async () => {
    expect(usesInMemoryStore("launch")).toBe(false);
    const config = readSessionPrivacyConfig(
      { SESSION_PRIVACY_APP_DATABASE_URL: URL_ },
      "launch",
      "app",
    );
    if (!config.ok) throw new Error("config");
    const store = sessionStoreFor(config.value, options);
    expect(store.ok && store.value).toBeInstanceOf(PgSessionStore);
  });

  it("refuses a worker's store and a plain connection in launch", () => {
    const worker = readSessionPrivacyConfig(
      { SESSION_PRIVACY_WORKER_DATABASE_URL: URL_ },
      "launch",
      "worker",
    );
    if (!worker.ok) throw new Error("config");
    const refused = sessionStoreFor(worker.value, options);
    expect(refused.ok ? "" : refused.error.code).toBe("VALIDATION_FAILED");
    const plain = readSessionPrivacyConfig(
      { SESSION_PRIVACY_APP_DATABASE_URL: "postgres://session_privacy_app@db.test.invalid/hbc" },
      "launch",
      "app",
    );
    if (!plain.ok) throw new Error("config");
    const noTls = sessionStoreFor(plain.value, options);
    expect(noTls.ok ? "" : noTls.error.code).toBe("VALIDATION_FAILED");
  });
});
