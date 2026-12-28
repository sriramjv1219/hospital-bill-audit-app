// Step 48: each rule of the configuration check against fake catalogue answers (Step 47;
// security-design section 4; Infrastructure Design R-01, R-08, R-11). The database form is
// tests/db/session-privacy/configCheck.test.ts. No server is touched.
import {
  checkRights,
  checkServer,
  configCheckCommand,
  EXPECTED_SETTINGS,
  expectedGrants,
  expectedRoles,
  formatReport,
  parseArgs,
  runConfigCheck,
  type CatalogueReader,
  type GrantRow,
  type RightsView,
  type ServerView,
} from "@/scripts/session-privacy/config-check";
import { OWNER_SCHEMAS } from "@/units/session-privacy";
import { OWNER_SCHEMAS as MIGRATED } from "@/scripts/session-privacy/owner-migration";

/** A server as the infrastructure specification sets it, in CI (no TLS, no replica). */
function goodServer(overrides: Partial<ServerView> = {}): ServerView {
  return {
    settings: {
      ...EXPECTED_SETTINGS,
      max_connections: "250",
      shared_preload_libraries: "",
      session_preload_libraries: "",
      local_preload_libraries: "",
      ssl: "off",
      ssl_min_protocol_version: "TLSv1.2",
      recovery_min_apply_delay: "0",
    },
    overrides: [
      { database: "", role: "session_privacy_app", setting: "statement_timeout", value: "5s" },
    ],
    extensions: ["plpgsql"],
    logicalSlots: 0,
    publications: 0,
    connectedReplicas: 0,
    replicaApplyDelays: [],
    ...overrides,
  };
}

/** The same in launch: TLS on and plain connections refused. */
const launchServer = (overrides: Partial<ServerView> = {}) =>
  goodServer({
    plainConnectionRefused: true,
    ...overrides,
    settings: { ...goodServer().settings, ssl: "on", ...overrides.settings },
  });

/** The rights exactly as the migrations make them, with the owners' implicit rights. */
function goodRights(): RightsView {
  const roles = Object.fromEntries(
    Object.entries(expectedRoles()).map(([role, limits]) => [
      role,
      {
        connectionLimit: limits.connectionLimit,
        settings: Object.entries(limits.settings).map(([k, v]) => `${k}=${v}`),
        owned: 0,
      },
    ]),
  );
  const grants: GrantRow[] = [
    ...expectedGrants().map((g) => ({ ...g, isOwner: false })),
    {
      kind: "table",
      schema: "session_privacy",
      name: "session",
      grantee: "session_privacy_migrate",
      privilege: "TRUNCATE",
      isOwner: true,
    },
    {
      kind: "function",
      schema: "session_feedback_insights",
      name: "remove_expired",
      grantee: "session_feedback_insights_owner",
      privilege: "EXECUTE",
      isOwner: true,
    },
  ];
  return { roles, grants };
}

const fails = (lines: { status: string; name: string }[]) =>
  lines.filter((l) => l.status === "fail").map((l) => l.name);

describe("pre-migration (the server)", () => {
  it("passes a server set as specified, in ci and in launch", () => {
    expect(fails(checkServer(goodServer(), "ci"))).toEqual([]);
    expect(fails(checkServer(launchServer(), "launch"))).toEqual([]);
  });

  it.each(Object.entries(EXPECTED_SETTINGS))("fails %s with any other value", (name) => {
    const wrong = goodServer({ settings: { ...goodServer().settings, [name]: "all" } });
    expect(fails(checkServer(wrong, "ci"))).toEqual([name]);
  });

  it("fails each R-11 sampling setting turned on", () => {
    for (const [name, value] of [
      ["log_min_duration_sample", "0"],
      ["log_transaction_sample_rate", "0.01"],
    ] as const) {
      const wrong = goodServer({ settings: { ...goodServer().settings, [name]: value } });
      expect(fails(checkServer(wrong, "ci"))).toEqual([name]);
    }
  });

  it("fails max_connections below 250 (R-08), and passes it above", () => {
    const low = goodServer({ settings: { ...goodServer().settings, max_connections: "249" } });
    expect(fails(checkServer(low, "ci"))).toEqual(["max_connections"]);
    const high = goodServer({ settings: { ...goodServer().settings, max_connections: "400" } });
    expect(fails(checkServer(high, "ci"))).toEqual([]);
  });

  it("fails a role-level log_statement = 'all' and a query-capture setting, but not a timeout", () => {
    const report = checkServer(
      goodServer({
        overrides: [
          { database: "", role: "session_privacy_app", setting: "log_statement", value: "all" },
          { database: "app", role: "", setting: "auto_explain.log_min_duration", value: "0" },
          { database: "", role: "session_privacy_worker", setting: "lock_timeout", value: "2s" },
        ],
      }),
      "ci",
    );
    expect(fails(report)).toEqual(["pg_db_role_setting"]);
    const detail = report.find((l) => l.name === "pg_db_role_setting")!.detail;
    expect(detail).toContain("log_statement = all for role session_privacy_app");
    expect(detail).toContain("auto_explain.log_min_duration");
    expect(detail).not.toContain("lock_timeout");
  });

  it("fails query capture preloaded or installed", () => {
    const preloaded = goodServer({
      settings: { ...goodServer().settings, shared_preload_libraries: "pg_stat_statements, foo" },
    });
    expect(fails(checkServer(preloaded, "ci"))).toEqual(["shared_preload_libraries"]);
    const installed = goodServer({ extensions: ["plpgsql", "pgaudit"] });
    expect(fails(checkServer(installed, "ci"))).toEqual(["pg_extension"]);
  });

  it("fails a logical slot and a publication", () => {
    expect(fails(checkServer(goodServer({ logicalSlots: 1, publications: 2 }), "ci"))).toEqual([
      "pg_replication_slots",
      "pg_publication",
    ]);
  });

  it("in launch, fails TLS off, an old protocol floor and an accepted plain connection", () => {
    const report = checkServer(
      launchServer({
        plainConnectionRefused: false,
        settings: { ...launchServer().settings, ssl: "off", ssl_min_protocol_version: "TLSv1" },
      }),
      "launch",
    );
    expect(fails(report)).toEqual(["ssl", "ssl_min_protocol_version", "plain connection"]);
    // The same rows are notes only in ci, where the server has no TLS.
    expect(fails(checkServer(goodServer({ plainConnectionRefused: false }), "ci"))).toEqual([]);
  });

  it("in launch, fails a delayed replica and a replica it could not read", () => {
    expect(
      fails(
        checkServer(launchServer({ connectedReplicas: 1, replicaApplyDelays: ["5min"] }), "launch"),
      ),
    ).toEqual(["replicas"]);
    expect(
      fails(
        checkServer(launchServer({ connectedReplicas: 2, replicaApplyDelays: ["0"] }), "launch"),
      ),
    ).toEqual(["replicas"]);
    expect(
      fails(
        checkServer(launchServer({ connectedReplicas: 1, replicaApplyDelays: ["0"] }), "launch"),
      ),
    ).toEqual([]);
    const standby = launchServer({
      settings: { ...launchServer().settings, recovery_min_apply_delay: "1h" },
    });
    expect(fails(checkServer(standby, "launch"))).toEqual(["recovery_min_apply_delay"]);
  });
});

describe("post-migration (the role rights, R-01)", () => {
  it("passes the rights the migrations make, with the owners' own rights left alone", () => {
    const lines = checkRights(goodRights());
    expect(fails(lines)).toEqual([]);
    expect(lines.filter((l) => l.status === "note")).toEqual([]);
  });

  it("rollback: an extra grant left by a later release is reported by name and passes", () => {
    const rights = goodRights();
    const extra: GrantRow = {
      kind: "table",
      schema: "session_privacy",
      name: "session_note",
      grantee: "session_privacy_app",
      privilege: "SELECT",
      isOwner: false,
    };
    const lines = checkRights({ ...rights, grants: [...rights.grants, extra] });
    expect(fails(lines)).toEqual([]);
    expect(lines.filter((l) => l.status === "note").map((l) => l.detail)).toEqual([
      "SELECT on table session_privacy.session_note to session_privacy_app (not listed by this release; left in place)",
    ]);
  });

  it("fails a missing grant, naming it", () => {
    const rights = goodRights();
    const grants = rights.grants.filter(
      (g) => !(g.name === "alert_state" && g.privilege === "UPDATE"),
    );
    const lines = checkRights({ ...rights, grants });
    expect(fails(lines)).toEqual(["listed grants"]);
    expect(lines.find((l) => l.name === "listed grants")!.detail).toBe(
      "missing: UPDATE on table session_privacy.alert_state to session_privacy_worker",
    );
  });

  it("fails any right for PUBLIC, even one a later release would leave", () => {
    const rights = goodRights();
    const lines = checkRights({
      ...rights,
      grants: [
        ...rights.grants,
        {
          kind: "schema",
          schema: "session_feedback_insights",
          name: "session_feedback_insights",
          grantee: "PUBLIC",
          privilege: "USAGE",
          isOwner: false,
        },
      ],
    });
    expect(fails(lines)).toEqual(["PUBLIC"]);
  });

  it("fails remove_expired() executable by a role other than session_privacy_worker", () => {
    const rights = goodRights();
    const lines = checkRights({
      ...rights,
      grants: [
        ...rights.grants,
        {
          kind: "function",
          schema: "session_feedback_insights",
          name: "remove_expired",
          grantee: "session_feedback_insights_app",
          privilege: "EXECUTE",
          isOwner: false,
        },
      ],
    });
    expect(fails(lines)).toEqual(["remove_expired()"]);
    expect(lines.filter((l) => l.status === "note")).toEqual([]);
  });

  it("fails a missing role, a runtime role that owns something, a wrong limit or timeout", () => {
    const rights = goodRights();
    const roles = { ...rights.roles };
    delete roles.session_feedback_insights_worker;
    roles.session_privacy_app = { ...roles.session_privacy_app!, owned: 1 };
    roles.session_privacy_worker = {
      connectionLimit: 40,
      settings: ["statement_timeout=5s", "lock_timeout=2s"],
      owned: 0,
    };
    expect(fails(checkRights({ ...rights, roles }))).toEqual([
      "session_privacy_app owns",
      "session_privacy_worker connection limit",
      "session_privacy_worker idle_in_transaction_session_timeout",
      "session_feedback_insights_worker",
    ]);
  });
});

describe("running a phase and the command", () => {
  const reader = (server: ServerView, rights: RightsView): CatalogueReader => ({
    server: async () => server,
    rights: async () => rights,
  });

  it("checks the same owner schemas as the owner migrations", () => {
    expect([...OWNER_SCHEMAS]).toEqual(MIGRATED.map((o) => o.schema));
    expect(Object.keys(expectedRoles())).toEqual([
      "session_privacy_app",
      "session_privacy_worker",
      "session_feedback_insights_app",
      "session_feedback_insights_worker",
    ]);
  });

  it("answers each phase from its own reads, and a failed read as a failed check", async () => {
    const good = reader(goodServer(), goodRights());
    expect(
      (await runConfigCheck({ reader: good, profile: "ci", phase: "pre-migration" })).passed,
    ).toBe(true);
    expect(
      (await runConfigCheck({ reader: good, profile: "ci", phase: "post-migration" })).passed,
    ).toBe(true);
    const broken: CatalogueReader = {
      server: async () => {
        throw Object.assign(new Error("password authentication failed for user"), {
          code: "28P01",
        });
      },
      rights: async () => goodRights(),
    };
    const report = await runConfigCheck({ reader: broken, profile: "ci", phase: "pre-migration" });
    expect(report.passed).toBe(false);
    expect(formatReport(report)).toContain("catalogue could not be read (28P01)");
    expect(formatReport(report)).not.toContain("password authentication");
  });

  it("parses its arguments and refuses anything else", () => {
    expect(parseArgs(["--profile", "ci", "--phase", "pre-migration"])).toEqual({
      profile: "ci",
      phase: "pre-migration",
    });
    expect(parseArgs(["--profile", "staging", "--phase", "pre-migration"])).toBeUndefined();
    expect(parseArgs(["--profile", "ci"])).toBeUndefined();
  });

  it("reads only its own credential, and never prints it", async () => {
    const url = "postgres://session_privacy_check:made-up-secret@127.0.0.1:1/db";
    const refused = await configCheckCommand(["--profile", "ci", "--phase", "pre-migration"], {
      SESSION_PRIVACY_CHECK_DATABASE_URL: url,
      SESSION_PRIVACY_MIGRATION_DATABASE_URL: url,
    });
    expect(refused.exitCode).toBe(2);
    expect(refused.text).not.toContain("made-up-secret");
    const ran = await configCheckCommand(
      ["--profile", "ci", "--phase", "post-migration"],
      { SESSION_PRIVACY_CHECK_DATABASE_URL: url },
      () => reader(goodServer(), goodRights()),
    );
    expect(ran.exitCode).toBe(0);
    expect(ran.text).not.toContain("made-up-secret");
    const failing = await configCheckCommand(
      ["--profile", "ci", "--phase", "pre-migration"],
      { SESSION_PRIVACY_CHECK_DATABASE_URL: url },
      () => reader(goodServer({ publications: 1 }), goodRights()),
    );
    expect(failing.exitCode).toBe(1);
    expect(failing.text).toContain("FAILED");
    const usage = await configCheckCommand([], {});
    expect(usage.exitCode).toBe(2);
  });
});
