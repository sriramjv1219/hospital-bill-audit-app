// The session server's configuration check (code-generation Step 47; security-design section 4;
// infrastructure-specification "Session server settings" and "Roles and per-role limits";
// cicd-pipeline sections 2 and 3; NFR7.1, NFR8.2, NFR8.3, NFR14.7; Infrastructure Design R-01,
// R-08, R-11). It signs in as `session_privacy_check`, which reads settings and catalogue views and
// no table, and prints setting names and values only, never a row.
//
//   SESSION_PRIVACY_CHECK_DATABASE_URL=... npx tsx --conditions=react-server \
//     --import ./scripts/lib/server-only-hook.mjs scripts/session-privacy/config-check.ts \
//     --profile ci|launch --phase pre-migration|post-migration
//
// It runs in two phases around the migration step (R-01), through `deploy-gate.ts`:
//
// - **pre-migration** reads only the server, so the first deploy to a new environment passes once the
//   bootstrap has run: the logging settings (with R-11's two sampling settings), `ssl` and its minimum
//   protocol with a plain connection refused (`launch` only), the preload libraries and the installed
//   extensions (no query capture), the isolation, every per-role and per-database override of those
//   settings (none allowed), logical replication slots and publications (none), each replica's
//   `recovery_min_apply_delay` (0, `launch` only) and `max_connections` (at least 250, R-08);
// - **post-migration** reads the role rights: each runtime role exists, owns nothing, has its listed
//   grants, timeouts and connection limit; `PUBLIC` has no right in `session_privacy` or an owner
//   schema; `remove_expired()` is executable only by `session_privacy_worker`. On a rollback to an
//   older release a missing or wrong item fails, and an extra grant a later release left is reported
//   by name and passes (R-01).
//
// `--profile ci` differs from `launch` only in the `ssl` and replica rows, which expect the CI values
// (no TLS, no replica); those rows are checked in `launch` at every deploy.
import { Client } from "pg";
import {
  CHECK_DATABASE_URL_ENV,
  readCheckDatabaseUrl,
  readCheckReplicaUrls,
} from "@/units/session-privacy/config";
import {
  OWNER_CONNECTION_LIMITS,
  ownerSchemaRoles,
} from "@/contracts/server/store/ownerSchemaTemplate";
import { OWNER_SCHEMAS } from "@/units/session-privacy/sweep/housekeeping";

/** Which server the check expects. */
export type CheckProfile = "ci" | "launch";
/** Which part runs. */
export type CheckPhase = "pre-migration" | "post-migration";

export const CHECK_PROFILES: readonly CheckProfile[] = ["ci", "launch"];
export const CHECK_PHASES: readonly CheckPhase[] = ["pre-migration", "post-migration"];

/** One line of the report: a setting or right, with its value; never a row. */
export interface CheckLine {
  readonly status: "pass" | "fail" | "note";
  readonly name: string;
  readonly detail: string;
}

/** The answer of one phase. */
export interface ConfigCheckReport {
  readonly profile: CheckProfile;
  readonly phase: CheckPhase;
  readonly lines: readonly CheckLine[];
  readonly passed: boolean;
}

// ---------- What the server must say (security-design section 4; R-08, R-11) ----------

/** The logging and isolation settings and their only accepted value. */
export const EXPECTED_SETTINGS: Readonly<Record<string, string>> = Object.freeze({
  log_statement: "none",
  log_min_duration_statement: "-1",
  log_duration: "off",
  log_error_verbosity: "terse",
  log_min_error_statement: "panic",
  log_lock_waits: "off",
  log_min_duration_sample: "-1",
  log_transaction_sample_rate: "0",
  default_transaction_isolation: "read committed",
});

/** The server connection minimum (R-08). */
export const MIN_MAX_CONNECTIONS = 250;

/** The protocol floors `launch` accepts (NFR7.1). */
export const ACCEPTED_SSL_MIN_PROTOCOLS: readonly string[] = ["TLSv1.2", "TLSv1.3"];

/** Libraries and extensions that capture statement text or parameters (NFR8.3 (b)). */
export const QUERY_CAPTURE: readonly string[] = [
  "auto_explain",
  "pg_stat_statements",
  "pg_stat_monitor",
  "pgaudit",
  "pg_qualstats",
  "pg_store_plans",
  "pg_stat_kcache",
  "pg_wait_sampling",
  "pg_show_plans",
  "pg_tracing",
  "pgsentinel",
  "powa",
];

/** Settings no role or database may override (the logging, isolation and preload rows). */
export const NO_OVERRIDE: readonly string[] = [
  ...Object.keys(EXPECTED_SETTINGS),
  "session_preload_libraries",
  "local_preload_libraries",
];

/** Every server setting the pre-migration phase reads. */
export const PRE_SETTING_NAMES: readonly string[] = [
  ...Object.keys(EXPECTED_SETTINGS),
  "max_connections",
  "shared_preload_libraries",
  "session_preload_libraries",
  "local_preload_libraries",
  "ssl",
  "ssl_min_protocol_version",
  "recovery_min_apply_delay",
];

// ---------- The role rights (security-design sections 2 and 3; migration 0001; the template) ----------

/** A runtime role's limits. */
export interface RoleLimits {
  readonly connectionLimit: number;
  readonly settings: Readonly<Record<string, string>>;
}

const RUNTIME_LIMITS = {
  statement_timeout: "5s",
  lock_timeout: "2s",
  idle_in_transaction_session_timeout: "10s",
} as const;

/** The session-privacy schema. */
export const SESSION_SCHEMA = "session_privacy";
/** The function only `session_privacy_worker` may run in each owner schema. */
export const REMOVE_EXPIRED = "remove_expired";
/** The one role that may run it. */
export const REMOVE_EXPIRED_RUNNER = "session_privacy_worker";

/** One expected right: on a table, a schema (`USAGE`) or a function (`EXECUTE`). */
export interface ExpectedGrant {
  readonly kind: "table" | "schema" | "function";
  readonly schema: string;
  /** The table or function name; the schema name for a schema grant. */
  readonly name: string;
  readonly grantee: string;
  readonly privilege: string;
}

const ALL = ["SELECT", "INSERT", "UPDATE", "DELETE"];
const NO_DELETE = ["SELECT", "INSERT", "UPDATE"];

/** The runtime roles and their limits, for the given owner schemas. */
export function expectedRoles(ownerSchemas: readonly string[] = OWNER_SCHEMAS) {
  const roles: Record<string, RoleLimits> = {
    session_privacy_app: { connectionLimit: 20, settings: RUNTIME_LIMITS },
    session_privacy_worker: { connectionLimit: 38, settings: RUNTIME_LIMITS },
  };
  for (const schema of ownerSchemas) {
    const r = ownerSchemaRoles(schema);
    roles[r.app] = { connectionLimit: OWNER_CONNECTION_LIMITS.app, settings: RUNTIME_LIMITS };
    roles[r.worker] = { connectionLimit: OWNER_CONNECTION_LIMITS.worker, settings: RUNTIME_LIMITS };
  }
  return Object.freeze(roles);
}

/** Every listed grant, for the given owner schemas. */
export function expectedGrants(ownerSchemas: readonly string[] = OWNER_SCHEMAS): ExpectedGrant[] {
  const grants: ExpectedGrant[] = [];
  const table = (schema: string, name: string, grantee: string, privileges: string[]) => {
    for (const privilege of privileges)
      grants.push({ kind: "table", schema, name, grantee, privilege });
  };
  const s = SESSION_SCHEMA;
  for (const role of ["session_privacy_app", "session_privacy_worker"]) {
    grants.push({ kind: "schema", schema: s, name: s, grantee: role, privilege: "USAGE" });
    for (const name of [
      "session",
      "owner_attempt",
      "consent_record",
      "patient_declaration",
      "session_rate_count",
    ])
      table(s, name, role, ALL);
  }
  for (const name of ["session_call_count", "session_start_count"]) {
    table(s, name, "session_privacy_app", NO_DELETE);
    table(s, name, "session_privacy_worker", ALL);
  }
  table(s, "alert_state", "session_privacy_worker", NO_DELETE);
  for (const schema of ownerSchemas) {
    const r = ownerSchemaRoles(schema);
    for (const role of [r.app, r.worker, REMOVE_EXPIRED_RUNNER])
      grants.push({ kind: "schema", schema, name: schema, grantee: role, privilege: "USAGE" });
    for (const name of ["closed_session", "guarded_row"]) {
      table(schema, name, r.app, ALL);
      table(schema, name, r.worker, ALL);
    }
    grants.push({
      kind: "function",
      schema,
      name: REMOVE_EXPIRED,
      grantee: REMOVE_EXPIRED_RUNNER,
      privilege: "EXECUTE",
    });
  }
  return grants;
}

// ---------- What the catalogue answers ----------

/** One per-role or per-database setting (`pg_db_role_setting`). */
export interface SettingOverride {
  /** The database it applies to; empty for every database. */
  readonly database: string;
  /** The role it applies to; empty for every role. */
  readonly role: string;
  readonly setting: string;
  readonly value: string;
}

/** What the pre-migration phase reads. */
export interface ServerView {
  readonly settings: Readonly<Record<string, string | undefined>>;
  readonly overrides: readonly SettingOverride[];
  readonly extensions: readonly string[];
  readonly logicalSlots: number;
  readonly publications: number;
  /** Replicas connected to this server (`pg_stat_replication`). */
  readonly connectedReplicas: number;
  /** `recovery_min_apply_delay` read on each replica the check could reach. */
  readonly replicaApplyDelays: readonly string[];
  /** Whether a connection without TLS was refused (`launch` only; undefined when not tried). */
  readonly plainConnectionRefused?: boolean;
}

/** One right as the catalogue lists it (from `aclexplode`, defaults included). */
export interface GrantRow {
  readonly kind: "table" | "schema" | "function";
  readonly schema: string;
  readonly name: string;
  /** A role name, or `PUBLIC`. */
  readonly grantee: string;
  readonly privilege: string;
  /** True when the grantee owns the object (its own implicit rights). */
  readonly isOwner: boolean;
}

/** One role as the catalogue lists it. */
export interface RoleRow {
  readonly connectionLimit: number;
  /** Its own settings for every database (`name=value`). */
  readonly settings: readonly string[];
  /** Objects it owns in this database, and databases it owns. */
  readonly owned: number;
}

/** What the post-migration phase reads. */
export interface RightsView {
  readonly roles: Readonly<Record<string, RoleRow | undefined>>;
  readonly grants: readonly GrantRow[];
}

/** How the check reads the catalogue: PostgreSQL, or a fake in the unit tests. */
export interface CatalogueReader {
  server(profile: CheckProfile): Promise<ServerView>;
  rights(input: { schemas: readonly string[]; roles: readonly string[] }): Promise<RightsView>;
}

// ---------- The rules ----------

const pass = (name: string, detail: string): CheckLine => ({ status: "pass", name, detail });
const failed = (name: string, detail: string): CheckLine => ({ status: "fail", name, detail });
const note = (name: string, detail: string): CheckLine => ({ status: "note", name, detail });

const libraries = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((part) => part.trim().replace(/^"|"$/g, ""))
    .filter((part) => part !== "");

const captures = (name: string) =>
  QUERY_CAPTURE.some((c) => name === c || name.startsWith(`${c}.`));

/** The pre-migration rules over what the server answered. */
export function checkServer(view: ServerView, profile: CheckProfile): CheckLine[] {
  const lines: CheckLine[] = [];
  for (const [name, expected] of Object.entries(EXPECTED_SETTINGS)) {
    const value = view.settings[name];
    lines.push(
      value === expected
        ? pass(name, `= ${value}`)
        : failed(name, `= ${value ?? "(unreadable)"}, expected ${expected}`),
    );
  }
  const maxConnections = Number(view.settings.max_connections);
  lines.push(
    Number.isInteger(maxConnections) && maxConnections >= MIN_MAX_CONNECTIONS
      ? pass("max_connections", `= ${maxConnections}`)
      : failed(
          "max_connections",
          `= ${view.settings.max_connections ?? "(unreadable)"}, expected at least ${MIN_MAX_CONNECTIONS}`,
        ),
  );
  for (const name of [
    "shared_preload_libraries",
    "session_preload_libraries",
    "local_preload_libraries",
  ]) {
    const loaded = libraries(view.settings[name]).filter(captures);
    lines.push(
      loaded.length === 0
        ? pass(name, `= ${view.settings[name] || "(empty)"}`)
        : failed(name, `loads query capture: ${loaded.join(", ")}`),
    );
  }
  const extensions = view.extensions.filter(captures);
  lines.push(
    extensions.length === 0
      ? pass("pg_extension", "no query-capture extension")
      : failed("pg_extension", `query-capture extension installed: ${extensions.join(", ")}`),
  );
  const overrides = view.overrides.filter(
    (o) => NO_OVERRIDE.includes(o.setting) || captures(o.setting),
  );
  lines.push(
    overrides.length === 0
      ? pass("pg_db_role_setting", "no role or database overrides a checked setting")
      : failed(
          "pg_db_role_setting",
          overrides
            .map(
              (o) =>
                `${o.setting} = ${o.value} for role ${o.role || "(all)"} in database ${o.database || "(all)"}`,
            )
            .join("; "),
        ),
  );
  lines.push(
    view.logicalSlots === 0
      ? pass("pg_replication_slots", "no logical slot")
      : failed("pg_replication_slots", `${view.logicalSlots} logical slot(s)`),
  );
  lines.push(
    view.publications === 0
      ? pass("pg_publication", "no publication")
      : failed("pg_publication", `${view.publications} publication(s)`),
  );
  if (profile === "launch") {
    lines.push(
      view.settings.ssl === "on"
        ? pass("ssl", "= on")
        : failed("ssl", `= ${view.settings.ssl ?? "(unreadable)"}, expected on`),
    );
    const floor = view.settings.ssl_min_protocol_version;
    lines.push(
      floor !== undefined && ACCEPTED_SSL_MIN_PROTOCOLS.includes(floor)
        ? pass("ssl_min_protocol_version", `= ${floor}`)
        : failed(
            "ssl_min_protocol_version",
            `= ${floor ?? "(unreadable)"}, expected TLSv1.2 or later`,
          ),
    );
    lines.push(
      view.plainConnectionRefused === true
        ? pass("plain connection", "refused")
        : failed("plain connection", "a connection without TLS was not refused"),
    );
    const own = view.settings.recovery_min_apply_delay;
    lines.push(
      own === undefined || own === "0"
        ? pass("recovery_min_apply_delay", `= ${own ?? "0"} on this server`)
        : failed("recovery_min_apply_delay", `= ${own} on this server, expected 0`),
    );
    const delayed = view.replicaApplyDelays.filter((d) => d !== "0");
    if (view.replicaApplyDelays.length < view.connectedReplicas) {
      lines.push(
        failed(
          "replicas",
          `${view.connectedReplicas} replica(s) connected, ${view.replicaApplyDelays.length} read: set SESSION_PRIVACY_CHECK_REPLICA_DATABASE_URLS`,
        ),
      );
    } else if (delayed.length > 0) {
      lines.push(
        failed(
          "replicas",
          `${delayed.length} replica(s) apply with a delay (${delayed.join(", ")})`,
        ),
      );
    } else {
      lines.push(
        pass("replicas", `${view.replicaApplyDelays.length} replica(s), each applies at once`),
      );
    }
  } else {
    lines.push(note("ssl", `= ${view.settings.ssl ?? "(unreadable)"} (checked in launch only)`));
    lines.push(note("replicas", `${view.connectedReplicas} connected (checked in launch only)`));
  }
  return lines;
}

const grantKey = (g: {
  kind: string;
  schema: string;
  name: string;
  grantee: string;
  privilege: string;
}) =>
  `${g.privilege} on ${g.kind} ${g.schema}${g.kind === "schema" ? "" : `.${g.name}`} to ${g.grantee}`;

/** The post-migration rules over the catalogue's rights, with R-01's rollback rule. */
export function checkRights(
  view: RightsView,
  ownerSchemas: readonly string[] = OWNER_SCHEMAS,
): CheckLine[] {
  const lines: CheckLine[] = [];
  for (const [role, limits] of Object.entries(expectedRoles(ownerSchemas))) {
    const row = view.roles[role];
    if (!row) {
      lines.push(failed(role, "the role does not exist"));
      continue;
    }
    lines.push(
      row.connectionLimit === limits.connectionLimit
        ? pass(`${role} connection limit`, `= ${row.connectionLimit}`)
        : failed(
            `${role} connection limit`,
            `= ${row.connectionLimit}, expected ${limits.connectionLimit}`,
          ),
    );
    for (const [setting, value] of Object.entries(limits.settings)) {
      const set = row.settings.find((s) => s.startsWith(`${setting}=`))?.slice(setting.length + 1);
      lines.push(
        set === value
          ? pass(`${role} ${setting}`, `= ${set}`)
          : failed(`${role} ${setting}`, `= ${set ?? "(not set)"}, expected ${value}`),
      );
    }
    lines.push(
      row.owned === 0
        ? pass(`${role} owns`, "nothing")
        : failed(`${role} owns`, `${row.owned} object(s); a runtime role owns nothing`),
    );
  }
  const present = new Set(view.grants.map(grantKey));
  const expected = expectedGrants(ownerSchemas);
  const expectedKeys = new Set(expected.map(grantKey));
  const missing = expected.filter((g) => !present.has(grantKey(g)));
  lines.push(
    missing.length === 0
      ? pass("listed grants", `all ${expected.length} present`)
      : failed("listed grants", `missing: ${missing.map(grantKey).join("; ")}`),
  );
  const publicRights = view.grants.filter((g) => g.grantee === "PUBLIC");
  lines.push(
    publicRights.length === 0
      ? pass("PUBLIC", "no right in session_privacy or an owner schema")
      : failed("PUBLIC", publicRights.map(grantKey).join("; ")),
  );
  const runners = view.grants.filter(
    (g) =>
      g.kind === "function" &&
      g.name === REMOVE_EXPIRED &&
      g.privilege === "EXECUTE" &&
      !g.isOwner &&
      g.grantee !== REMOVE_EXPIRED_RUNNER &&
      g.grantee !== "PUBLIC",
  );
  lines.push(
    runners.length === 0
      ? pass("remove_expired()", `executable only by ${REMOVE_EXPIRED_RUNNER}`)
      : failed(
          "remove_expired()",
          `also executable by ${runners.map((g) => g.grantee).join(", ")}`,
        ),
  );
  const extra = view.grants.filter(
    (g) =>
      !g.isOwner &&
      g.grantee !== "PUBLIC" &&
      !(g.kind === "function" && g.name === REMOVE_EXPIRED) &&
      !expectedKeys.has(grantKey(g)),
  );
  for (const g of extra) {
    lines.push(note("extra grant", `${grantKey(g)} (not listed by this release; left in place)`));
  }
  return lines;
}

/** Runs one phase against the catalogue. */
export async function runConfigCheck(input: {
  readonly reader: CatalogueReader;
  readonly profile: CheckProfile;
  readonly phase: CheckPhase;
  readonly ownerSchemas?: readonly string[];
}): Promise<ConfigCheckReport> {
  const ownerSchemas = input.ownerSchemas ?? OWNER_SCHEMAS;
  let lines: CheckLine[];
  try {
    if (input.phase === "pre-migration") {
      lines = checkServer(await input.reader.server(input.profile), input.profile);
    } else {
      const roles = Object.keys(expectedRoles(ownerSchemas));
      lines = checkRights(
        await input.reader.rights({ schemas: [SESSION_SCHEMA, ...ownerSchemas], roles }),
        ownerSchemas,
      );
    }
  } catch (error) {
    // The driver's message names the server and the code, never a value of a row.
    const code = (error as { code?: string }).code;
    lines = [failed("catalogue", `could not be read${code ? ` (${code})` : ""}`)];
  }
  return {
    profile: input.profile,
    phase: input.phase,
    lines,
    passed: lines.every((l) => l.status !== "fail"),
  };
}

/** The printed report: one line per setting or right. */
export function formatReport(report: ConfigCheckReport): string {
  const head = `session-privacy configuration check (${report.profile}, ${report.phase}): ${report.passed ? "passed" : "FAILED"}`;
  return [head, ...report.lines.map((l) => `${l.status.padEnd(4)} ${l.name} ${l.detail}`)].join(
    "\n",
  );
}

// ---------- PostgreSQL ----------

/** A connection string with `sslmode` set. */
function withSslMode(url: string, mode: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("sslmode", mode);
  return parsed.toString();
}

async function withClient<T>(url: string, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  client.on("error", () => undefined);
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/** The catalogue on PostgreSQL, signed in as `session_privacy_check`. */
export function pgCatalogueReader(input: {
  readonly url: string;
  readonly replicaUrls?: readonly string[];
}): CatalogueReader {
  return {
    async server(profile) {
      const view = await withClient(input.url, async (client) => {
        const settings = await client.query<{ name: string; setting: string }>(
          "SELECT name, setting FROM pg_catalog.pg_settings WHERE name = ANY($1::text[])",
          [PRE_SETTING_NAMES],
        );
        const overrides = await client.query<{ db: string; role: string; config: string[] }>(
          `SELECT COALESCE(d.datname, '') AS db, COALESCE(r.rolname, '') AS role, s.setconfig AS config
           FROM pg_catalog.pg_db_role_setting s
           LEFT JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
           LEFT JOIN pg_catalog.pg_roles r ON r.oid = s.setrole`,
        );
        const extensions = await client.query<{ extname: string }>(
          "SELECT extname FROM pg_catalog.pg_extension",
        );
        const counts = await client.query<{ slots: number; pubs: number; replicas: number }>(
          `SELECT (SELECT count(*)::integer FROM pg_catalog.pg_replication_slots
                    WHERE slot_type = 'logical') AS slots,
                  (SELECT count(*)::integer FROM pg_catalog.pg_publication) AS pubs,
                  (SELECT count(*)::integer FROM pg_catalog.pg_stat_replication) AS replicas`,
        );
        return {
          settings: Object.fromEntries(settings.rows.map((r) => [r.name, r.setting])),
          overrides: overrides.rows.flatMap((r) =>
            (r.config ?? []).map((entry) => {
              const at = entry.indexOf("=");
              return {
                database: r.db,
                role: r.role,
                setting: entry.slice(0, at),
                value: entry.slice(at + 1),
              };
            }),
          ),
          extensions: extensions.rows.map((r) => r.extname),
          logicalSlots: counts.rows[0]!.slots,
          publications: counts.rows[0]!.pubs,
          connectedReplicas: counts.rows[0]!.replicas,
        };
      });
      const replicaApplyDelays: string[] = [];
      let plainConnectionRefused: boolean | undefined;
      if (profile === "launch") {
        for (const replica of input.replicaUrls ?? []) {
          const delay = await withClient(replica, (client) =>
            client.query<{ d: string }>("SELECT current_setting('recovery_min_apply_delay') AS d"),
          );
          replicaApplyDelays.push(delay.rows[0]!.d);
        }
        try {
          await withClient(withSslMode(input.url, "disable"), async () => undefined);
          plainConnectionRefused = false;
        } catch {
          plainConnectionRefused = true;
        }
      }
      return {
        ...view,
        replicaApplyDelays,
        ...(plainConnectionRefused !== undefined ? { plainConnectionRefused } : {}),
      };
    },
    async rights({ schemas, roles }) {
      return withClient(input.url, async (client) => {
        const roleRows = await client.query<{
          rolname: string;
          rolconnlimit: number;
          settings: string[] | null;
          owned: number;
        }>(
          `SELECT r.rolname, r.rolconnlimit,
             (SELECT s.setconfig FROM pg_catalog.pg_db_role_setting s
              WHERE s.setrole = r.oid AND s.setdatabase = 0) AS settings,
             ((SELECT count(*) FROM pg_catalog.pg_class c WHERE c.relowner = r.oid)
              + (SELECT count(*) FROM pg_catalog.pg_namespace n WHERE n.nspowner = r.oid)
              + (SELECT count(*) FROM pg_catalog.pg_proc p WHERE p.proowner = r.oid)
              + (SELECT count(*) FROM pg_catalog.pg_type t WHERE t.typowner = r.oid)
              + (SELECT count(*) FROM pg_catalog.pg_database d WHERE d.datdba = r.oid))::integer
               AS owned
           FROM pg_catalog.pg_roles r WHERE r.rolname = ANY($1::text[])`,
          [roles],
        );
        const grantee =
          "CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(a.grantee) END";
        const grants = await client.query<{
          kind: GrantRow["kind"];
          schema: string;
          name: string;
          grantee: string;
          privilege: string;
          is_owner: boolean;
        }>(
          `SELECT 'table' AS kind, n.nspname AS schema, c.relname AS name,
                  ${grantee} AS grantee, a.privilege_type AS privilege,
                  a.grantee = c.relowner AS is_owner
           FROM pg_catalog.pg_class c
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
           CROSS JOIN LATERAL pg_catalog.aclexplode(
             COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) a
           WHERE n.nspname = ANY($1::text[]) AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
           UNION ALL
           SELECT 'schema', n.nspname, n.nspname, ${grantee}, a.privilege_type,
                  a.grantee = n.nspowner
           FROM pg_catalog.pg_namespace n
           CROSS JOIN LATERAL pg_catalog.aclexplode(
             COALESCE(n.nspacl, pg_catalog.acldefault('n', n.nspowner))) a
           WHERE n.nspname = ANY($1::text[])
           UNION ALL
           SELECT 'function', n.nspname, p.proname, ${grantee}, a.privilege_type,
                  a.grantee = p.proowner
           FROM pg_catalog.pg_proc p
           JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
           CROSS JOIN LATERAL pg_catalog.aclexplode(
             COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) a
           WHERE n.nspname = ANY($1::text[])`,
          [schemas],
        );
        return {
          roles: Object.fromEntries(
            roleRows.rows.map((r) => [
              r.rolname,
              { connectionLimit: r.rolconnlimit, settings: r.settings ?? [], owned: r.owned },
            ]),
          ),
          grants: grants.rows.map((g) => ({
            kind: g.kind,
            schema: g.schema,
            name: g.name,
            grantee: g.grantee,
            privilege: g.privilege,
            isOwner: g.is_owner,
          })),
        };
      });
    },
  };
}

// ---------- The command ----------

/** Reads `--profile` and `--phase`; refuses anything else. */
export function parseArgs(
  args: readonly string[],
): { profile: CheckProfile; phase: CheckPhase } | undefined {
  const option = (name: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const profile = option("--profile");
  const phase = option("--phase");
  if (!CHECK_PROFILES.includes(profile as CheckProfile)) return undefined;
  if (!CHECK_PHASES.includes(phase as CheckPhase)) return undefined;
  return { profile: profile as CheckProfile, phase: phase as CheckPhase };
}

/**
 * The command's work: reads its own credential (and in `launch` the replica list), refuses every
 * other session-privacy credential, and in `launch` refuses a connection string without verified TLS.
 */
export async function configCheckCommand(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  makeReader: typeof pgCatalogueReader = pgCatalogueReader,
): Promise<{ report?: ConfigCheckReport; text: string; exitCode: number }> {
  const parsed = parseArgs(args);
  if (!parsed) {
    return {
      text: "usage: config-check --profile ci|launch --phase pre-migration|post-migration",
      exitCode: 2,
    };
  }
  const url = readCheckDatabaseUrl(env);
  if (!url.ok) return { text: `config-check: ${url.error.reason}`, exitCode: 2 };
  const replicas = readCheckReplicaUrls(env);
  if (!replicas.ok) return { text: `config-check: ${replicas.error.reason}`, exitCode: 2 };
  if (
    parsed.profile === "launch" &&
    new URL(url.value).searchParams.get("sslmode") !== "verify-full"
  ) {
    return {
      text: `config-check: ${CHECK_DATABASE_URL_ENV} must use sslmode=verify-full in launch`,
      exitCode: 2,
    };
  }
  const report = await runConfigCheck({
    reader: makeReader({ url: url.value, replicaUrls: replicas.value }),
    ...parsed,
  });
  return { report, text: formatReport(report), exitCode: report.passed ? 0 : 1 };
}

// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
/* istanbul ignore next -- the command-line entry; configCheckCommand is tested */
if (require.main === module) {
  configCheckCommand(process.argv.slice(2))
    .then(({ text, exitCode }) => {
      console.log(text);
      process.exitCode = exitCode;
    })
    .catch(() => {
      console.error("config-check: failed");
      process.exitCode = 1;
    });
}
