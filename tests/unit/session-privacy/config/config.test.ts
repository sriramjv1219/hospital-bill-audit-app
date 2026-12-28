// Step 8: the configuration of each process (ground rules; infrastructure-specification "Secrets"
// and "Test time scale"; Infrastructure Design R-02). Credentials are made-up strings built here.
import {
  AFTER_RESPONSE_ENV,
  APP_DATABASE_URL_ENV,
  BETA_ENABLED_ENV,
  CHECK_DATABASE_URL_ENV,
  CHECK_REPLICA_URLS_ENV,
  MIGRATION_DATABASE_URL_ENV,
  readCheckDatabaseUrl,
  readCheckReplicaUrls,
  readMigrationDatabaseUrl,
  readSessionPrivacyConfig,
  TIME_SCALE_ENV,
  WORKER_DATABASE_URL_ENV,
  type ProcessKind,
} from "@/units/session-privacy/config";

const url = (role: string) => `postgres://${role}@db.test.invalid/hbc`;

const codeOf = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error?.code);
const reasonOf = (r: { ok: boolean; error?: { reason: string } }) => (r.ok ? "" : r.error?.reason);

describe("readSessionPrivacyConfig", () => {
  it.each([
    ["app", APP_DATABASE_URL_ENV],
    ["worker", WORKER_DATABASE_URL_ENV],
    ["operator", WORKER_DATABASE_URL_ENV],
  ] as const)("gives the %s process its own credential", (kind, own) => {
    const config = readSessionPrivacyConfig({ [own]: url(kind) }, "launch", kind);
    expect(config).toEqual({
      ok: true,
      value: {
        process: kind,
        profile: "launch",
        databaseUrl: url(kind),
        afterResponse: "available",
        betaEnabled: false,
        timeScale: 1,
      },
    });
  });

  it("refuses a credential the process does not need, naming only the variable", () => {
    const secret = url("migrate-secret-value");
    const refused = readSessionPrivacyConfig(
      { [APP_DATABASE_URL_ENV]: url("app"), [MIGRATION_DATABASE_URL_ENV]: secret },
      "launch",
      "app",
    );
    expect(codeOf(refused)).toBe("VALIDATION_FAILED");
    expect(reasonOf(refused)).toContain(MIGRATION_DATABASE_URL_ENV);
    expect(reasonOf(refused)).not.toContain("migrate-secret-value");
    const worker = readSessionPrivacyConfig(
      { [WORKER_DATABASE_URL_ENV]: url("w"), [APP_DATABASE_URL_ENV]: url("a") },
      "test",
      "worker",
    );
    expect(reasonOf(worker)).toContain(APP_DATABASE_URL_ENV);
  });

  it("needs the process's own credential in launch, and not in test", () => {
    expect(reasonOf(readSessionPrivacyConfig({}, "launch", "worker"))).toContain(
      WORKER_DATABASE_URL_ENV,
    );
    const inTest = readSessionPrivacyConfig({}, "test", "worker");
    expect(inTest.ok && inTest.value.databaseUrl).toBeUndefined();
  });

  it("refuses an unknown process kind and a bad R-02 setting", () => {
    expect(codeOf(readSessionPrivacyConfig({}, "test", "browser" as ProcessKind))).toBe(
      "VALIDATION_FAILED",
    );
    expect(codeOf(readSessionPrivacyConfig({ [AFTER_RESPONSE_ENV]: "off" }, "test", "app"))).toBe(
      "VALIDATION_FAILED",
    );
    const unavailable = readSessionPrivacyConfig(
      { [AFTER_RESPONSE_ENV]: "unavailable" },
      "test",
      "app",
    );
    expect(unavailable.ok && unavailable.value.afterResponse).toBe("unavailable");
  });

  it("allows the beta switch on only in test", () => {
    const on = readSessionPrivacyConfig({ [BETA_ENABLED_ENV]: "true" }, "test", "app");
    expect(on.ok && on.value.betaEnabled).toBe(true);
    for (const profile of ["skeleton", "reader-test", "launch"] as const) {
      const env = { [BETA_ENABLED_ENV]: "true", [APP_DATABASE_URL_ENV]: url("app") };
      expect(reasonOf(readSessionPrivacyConfig(env, profile, "app"))).toContain(BETA_ENABLED_ENV);
    }
    expect(codeOf(readSessionPrivacyConfig({ [BETA_ENABLED_ENV]: "yes" }, "test", "app"))).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("takes the 1/10 time scale in test and refuses it in every other profile", () => {
    const fast = readSessionPrivacyConfig({ [TIME_SCALE_ENV]: "0.1" }, "test", "worker");
    expect(fast.ok && fast.value.timeScale).toBe(0.1);
    for (const profile of ["skeleton", "reader-test", "launch"] as const) {
      const env = { [TIME_SCALE_ENV]: "0.1", [WORKER_DATABASE_URL_ENV]: url("w") };
      expect(codeOf(readSessionPrivacyConfig(env, profile, "worker"))).toBe("VALIDATION_FAILED");
    }
    expect(codeOf(readSessionPrivacyConfig({ [TIME_SCALE_ENV]: "0.5" }, "test", "app"))).toBe(
      "VALIDATION_FAILED",
    );
  });
});

describe("the migration and check step credentials", () => {
  it("reads each step's own credential and refuses every other one", () => {
    expect(readMigrationDatabaseUrl({ [MIGRATION_DATABASE_URL_ENV]: url("m") })).toEqual({
      ok: true,
      value: url("m"),
    });
    expect(readCheckDatabaseUrl({ [CHECK_DATABASE_URL_ENV]: url("c") })).toEqual({
      ok: true,
      value: url("c"),
    });
    expect(
      reasonOf(
        readMigrationDatabaseUrl({
          [MIGRATION_DATABASE_URL_ENV]: url("m"),
          [APP_DATABASE_URL_ENV]: url("a"),
        }),
      ),
    ).toContain(APP_DATABASE_URL_ENV);
    expect(reasonOf(readCheckDatabaseUrl({}))).toContain(CHECK_DATABASE_URL_ENV);
  });
});

describe("the configuration check's replica list (Step 47)", () => {
  it("reads none, one or several replicas, and refuses an entry that is not PostgreSQL", () => {
    expect(readCheckReplicaUrls({})).toEqual({ ok: true, value: [] });
    expect(readCheckReplicaUrls({ [CHECK_REPLICA_URLS_ENV]: `${url("a")}, ${url("b")}` })).toEqual({
      ok: true,
      value: [url("a"), url("b")],
    });
    expect(codeOf(readCheckReplicaUrls({ [CHECK_REPLICA_URLS_ENV]: "https://x.invalid" }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(codeOf(readCheckReplicaUrls({ [CHECK_REPLICA_URLS_ENV]: "not a url" }))).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("is refused by every running process and by the migration step, but not by the check", () => {
    for (const kind of ["app", "worker", "operator"] as ProcessKind[]) {
      const read = readSessionPrivacyConfig({ [CHECK_REPLICA_URLS_ENV]: url("r") }, "test", kind);
      expect(reasonOf(read)).toContain(CHECK_REPLICA_URLS_ENV);
    }
    expect(
      reasonOf(
        readMigrationDatabaseUrl({
          [MIGRATION_DATABASE_URL_ENV]: url("m"),
          [CHECK_REPLICA_URLS_ENV]: url("r"),
        }),
      ),
    ).toContain(CHECK_REPLICA_URLS_ENV);
    expect(
      readCheckDatabaseUrl({
        [CHECK_DATABASE_URL_ENV]: url("c"),
        [CHECK_REPLICA_URLS_ENV]: url("r"),
      }).ok,
    ).toBe(true);
  });
});
