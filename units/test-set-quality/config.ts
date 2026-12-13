import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";

/*
 * The test-set-quality environment (code-generation plan ground rules and Step 1; security-design
 * section 10; NFR7.1, NFR7.12, NFR21.1). Every test-set environment name is read here and nowhere
 * else. Values come from the environment only, filled from the platform's secret store, never from
 * a file in the repository.
 *
 * Start-up refuses a credential the process does not need: the web process holds only the app
 * database role and the web file credential; the worker holds only the job, export and render ones.
 * The migration owner's URL is read only by the migration command. A refusal names the variable,
 * never its value.
 */

/** Which process this is: the web app or the worker (TEST_SET_PROCESS). */
export const TEST_SET_PROCESSES = ["web", "worker"] as const;
/** A test-set process kind. */
export type TestSetProcess = (typeof TEST_SET_PROCESSES)[number];

/** The four runtime credential holders of the role matrix (security-design section 1). */
export const TEST_SET_ROLES = ["app", "job", "export", "render"] as const;
/** A runtime credential holder. */
export type TestSetRole = (typeof TEST_SET_ROLES)[number];

/** The file credential of each runtime role: the app role pairs with the web file credential. */
export const FILE_CREDENTIAL_OF: Readonly<
  Record<TestSetRole, "WEB" | "JOB" | "EXPORT" | "RENDER">
> = { app: "WEB", job: "JOB", export: "EXPORT", render: "RENDER" };

/** The database URL variable of each runtime role. */
export const DATABASE_URL_ENV: Readonly<Record<TestSetRole, string>> = {
  app: "TEST_SET_APP_DATABASE_URL",
  job: "TEST_SET_JOB_DATABASE_URL",
  export: "TEST_SET_EXPORT_DATABASE_URL",
  render: "TEST_SET_RENDER_DATABASE_URL",
};

/** The migration owner's URL: the migration command only, never a running process. */
export const TEST_SET_MIGRATION_URL_ENV = "TEST_SET_MIGRATION_DATABASE_URL";

/** The file-credential variables of one credential. */
export function fileCredentialEnv(role: TestSetRole): { id: string; secret: string } {
  const name = FILE_CREDENTIAL_OF[role];
  return {
    id: `TEST_SET_FILE_${name}_ACCESS_KEY_ID`,
    secret: `TEST_SET_FILE_${name}_SECRET_ACCESS_KEY`,
  };
}

/** The roles each process may hold (security-design section 1). */
export const ROLES_OF_PROCESS: Readonly<Record<TestSetProcess, readonly TestSetRole[]>> = {
  web: ["app"],
  worker: ["job", "export", "render"],
};

/** Every credential variable a test-set process could be given. */
export function credentialVariables(): readonly string[] {
  return [
    ...TEST_SET_ROLES.map((role) => DATABASE_URL_ENV[role]),
    ...TEST_SET_ROLES.flatMap((role) => {
      const env = fileCredentialEnv(role);
      return [env.id, env.secret];
    }),
    TEST_SET_MIGRATION_URL_ENV,
  ];
}

/** A file credential, as the S3 client takes it. Never logged. */
export interface FileCredential {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

/** How the app reaches the renderer (Q4, Q14): a child process, or the launcher's socket. */
export const RENDERER_TRANSPORTS = ["child", "socket"] as const;
/** A renderer transport. */
export type RendererTransportKind = (typeof RENDERER_TRANSPORTS)[number];

/** The test-set configuration of one process, read once at start-up. */
export interface TestSetConfig {
  readonly process: TestSetProcess;
  /** TEST_SET_STORE_CLOSED=1: every route answers STORE_UNAVAILABLE and health `degraded`. */
  readonly storeClosed: boolean;
  /** The database URL of each role this process holds. */
  readonly databaseUrls: Readonly<Partial<Record<TestSetRole, string>>>;
  /** The file credential of each role this process holds. */
  readonly fileCredentials: Readonly<Partial<Record<TestSetRole, FileCredential>>>;
  readonly s3?: {
    readonly endpoint: string;
    readonly region: string;
    readonly pagesBucket: string;
    readonly workingBucket: string;
  };
  /** The per-bucket quotas in bytes (infrastructure-specification "File-area sizing"). */
  readonly quotas: { readonly pagesBytes?: number; readonly workingBytes?: number };
  readonly renderer: { readonly transport: RendererTransportKind; readonly socket?: string };
}

/** The environment as start-up reads it. */
export type TestSetEnv = Readonly<Record<string, string | undefined>>;

const present = (env: TestSetEnv, name: string) => (env[name] ?? "") !== "";

function quota(env: TestSetEnv, name: string): Result<number | undefined> {
  const raw = env[name];
  if (raw === undefined || raw === "") return ok(undefined);
  if (!/^[1-9]\d{0,15}$/.test(raw)) return fail("VALIDATION_FAILED", `${name} is not a byte count`);
  return ok(Number(raw));
}

/**
 * Reads the test-set configuration (ground rules; security-design section 10). Refuses, naming the
 * variable only: an unknown process kind; any credential this process does not hold, or the
 * migration owner's URL; half a file credential; a bad quota; a socket transport with no socket
 * path; a store-closed value other than `1` or `0`.
 */
export function readTestSetConfig(env: TestSetEnv): Result<TestSetConfig> {
  const processRaw = env.TEST_SET_PROCESS ?? "web";
  if (!(TEST_SET_PROCESSES as readonly string[]).includes(processRaw)) {
    return fail("VALIDATION_FAILED", "TEST_SET_PROCESS must be web or worker");
  }
  const kind = processRaw as TestSetProcess;
  const held = ROLES_OF_PROCESS[kind];
  if (present(env, TEST_SET_MIGRATION_URL_ENV)) {
    return fail(
      "VALIDATION_FAILED",
      `${TEST_SET_MIGRATION_URL_ENV} is for the migration command only`,
    );
  }
  const databaseUrls: Partial<Record<TestSetRole, string>> = {};
  const fileCredentials: Partial<Record<TestSetRole, FileCredential>> = {};
  for (const role of TEST_SET_ROLES) {
    const urlName = DATABASE_URL_ENV[role];
    const fileEnv = fileCredentialEnv(role);
    const mine = held.includes(role);
    for (const name of [urlName, fileEnv.id, fileEnv.secret]) {
      if (!mine && present(env, name)) {
        return fail("VALIDATION_FAILED", `${name} is not needed by the ${kind} process`);
      }
    }
    if (!mine) continue;
    if (present(env, urlName)) databaseUrls[role] = env[urlName]!;
    const hasId = present(env, fileEnv.id);
    const hasSecret = present(env, fileEnv.secret);
    if (hasId !== hasSecret) {
      return fail("VALIDATION_FAILED", `${fileEnv.id} and ${fileEnv.secret} come together`);
    }
    if (hasId) {
      fileCredentials[role] = {
        accessKeyId: env[fileEnv.id]!,
        secretAccessKey: env[fileEnv.secret]!,
      };
    }
  }
  const closedRaw = env.TEST_SET_STORE_CLOSED ?? "";
  if (!["", "0", "1"].includes(closedRaw)) {
    return fail("VALIDATION_FAILED", "TEST_SET_STORE_CLOSED must be 1 or 0");
  }
  const s3Names = [
    "TEST_SET_S3_ENDPOINT",
    "TEST_SET_S3_REGION",
    "TEST_SET_PAGES_BUCKET",
    "TEST_SET_WORKING_BUCKET",
  ] as const;
  const s3Count = s3Names.filter((name) => present(env, name)).length;
  if (s3Count !== 0 && s3Count !== s3Names.length) {
    return fail("VALIDATION_FAILED", "the four TEST_SET_S3 and bucket variables come together");
  }
  const pages = quota(env, "TEST_SET_PAGES_QUOTA_BYTES");
  if (!pages.ok) return pages;
  const working = quota(env, "TEST_SET_WORKING_QUOTA_BYTES");
  if (!working.ok) return working;
  const transportRaw = env.TEST_SET_RENDERER_TRANSPORT ?? "child";
  if (!(RENDERER_TRANSPORTS as readonly string[]).includes(transportRaw)) {
    return fail("VALIDATION_FAILED", "TEST_SET_RENDERER_TRANSPORT must be child or socket");
  }
  const socket = env.TEST_SET_RENDERER_SOCKET;
  if (transportRaw === "socket" && !(socket && socket.startsWith("/"))) {
    return fail("VALIDATION_FAILED", "TEST_SET_RENDERER_SOCKET must be an absolute path");
  }
  return ok({
    process: kind,
    storeClosed: closedRaw === "1",
    databaseUrls,
    fileCredentials,
    ...(s3Count
      ? {
          s3: {
            endpoint: env.TEST_SET_S3_ENDPOINT!,
            region: env.TEST_SET_S3_REGION!,
            pagesBucket: env.TEST_SET_PAGES_BUCKET!,
            workingBucket: env.TEST_SET_WORKING_BUCKET!,
          },
        }
      : {}),
    quotas: {
      ...(pages.value !== undefined ? { pagesBytes: pages.value } : {}),
      ...(working.value !== undefined ? { workingBytes: working.value } : {}),
    },
    renderer: {
      transport: transportRaw as RendererTransportKind,
      ...(transportRaw === "socket" ? { socket } : {}),
    },
  });
}

/** Where a residency decision came from: staff, or the test set-up code on a throwaway store. */
export type DecisionOrigin = "staff" | "test-setup";

/**
 * The launch start-up checks (Step 17; NFR7.12, BR2.7): a production process refuses a residency
 * decision made by the test set-up code, and the beta hand-over refuses to start while no decision
 * is in force. (The contracts runtime configuration already fixes the beta off in every profile, so
 * the second check is a guard for when it is wired.)
 */
export function startupChecks(input: {
  readonly nodeEnv: string | undefined;
  readonly decisionOrigin: DecisionOrigin | undefined;
  readonly betaEnabled: boolean;
}): Result<void> {
  if (input.nodeEnv === "production" && input.decisionOrigin === "test-setup") {
    return fail("VALIDATION_FAILED", "a test-setup residency decision is refused in production");
  }
  if (input.betaEnabled && input.decisionOrigin === undefined) {
    return fail("VALIDATION_FAILED", "the beta hand-over needs a residency decision in force");
  }
  return okVoid();
}
