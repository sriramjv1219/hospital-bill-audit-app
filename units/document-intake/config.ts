import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { BuildProfile } from "@/contracts/server/config/runtimeConfig";
import { fail, ok } from "@/contracts/server/errors/result";

/*
 * The document-intake environment (code-generation plan, ground rule "Secrets and environment
 * names"; security-design sections 1, 14 and 15; infrastructure-specification "Credentials per
 * process"; NFR7.1, NFR7.2, NFR9.1, NFR21.1; TS-1). Every document-intake environment name is read
 * here and nowhere else. Values come from the environment only, filled from the platform's secret
 * store, never from a file in the repository.
 *
 * Start-up refuses a credential the process does not need: the web process holds only `di_web`, the
 * web object-store credential and the probe token; the worker holds only `di_worker` and the worker
 * object-store credential. The migration URL is read only by the migration command. A refusal names
 * the variable, never its value.
 */

/** Which process this is (DOCUMENT_INTAKE_PROCESS). */
export const INTAKE_PROCESSES = ["web", "worker"] as const;
/** A document-intake process kind. */
export type IntakeProcess = (typeof INTAKE_PROCESSES)[number];

/** The database URL of each process (security-design section 1, the role matrix). */
export const INTAKE_DATABASE_URL_ENV: Readonly<Record<IntakeProcess, string>> = {
  web: "DOCUMENT_INTAKE_WEB_DATABASE_URL",
  worker: "DOCUMENT_INTAKE_WORKER_DATABASE_URL",
};

/** The migration step's URL (`di_migrate`): the migration command only, never a running process. */
export const INTAKE_MIGRATION_URL_ENV = "DOCUMENT_INTAKE_MIGRATION_DATABASE_URL";

/** The object-store credential variables of one process. */
export function intakeFileCredentialEnv(kind: IntakeProcess): { id: string; secret: string } {
  const name = kind === "web" ? "WEB" : "WORKER";
  return {
    id: `DOCUMENT_INTAKE_FILE_${name}_ACCESS_KEY_ID`,
    secret: `DOCUMENT_INTAKE_FILE_${name}_SECRET_ACCESS_KEY`,
  };
}

/** The probe session's secret (infrastructure-design review R-06): web process only. */
export const INTAKE_PROBE_TOKEN_ENV = "DOCUMENT_INTAKE_PROBE_TOKEN";

/** The three variables of the intake bucket; they come together. */
export const INTAKE_S3_ENV = [
  "DOCUMENT_INTAKE_S3_ENDPOINT",
  "DOCUMENT_INTAKE_S3_REGION",
  "DOCUMENT_INTAKE_BUCKET",
] as const;

/** Every variable this file reads, for the configuration test and the README. */
export const INTAKE_ENV_NAMES = [
  "DOCUMENT_INTAKE_PROCESS",
  INTAKE_DATABASE_URL_ENV.web,
  INTAKE_DATABASE_URL_ENV.worker,
  INTAKE_MIGRATION_URL_ENV,
  ...INTAKE_S3_ENV,
  intakeFileCredentialEnv("web").id,
  intakeFileCredentialEnv("web").secret,
  intakeFileCredentialEnv("worker").id,
  intakeFileCredentialEnv("worker").secret,
  "DOCUMENT_INTAKE_BUCKET_QUOTA_BYTES",
  "DOCUMENT_INTAKE_RENDERER_TRANSPORT",
  "DOCUMENT_INTAKE_RENDERER_SOCKET",
  "DOCUMENT_INTAKE_PERMITS",
  INTAKE_PROBE_TOKEN_ENV,
  "DOCUMENT_INTAKE_BETA",
  "DOCUMENT_INTAKE_WIRING",
] as const;

/**
 * What the contracts container wires as C8 (code-generation Steps 18 and 50): this unit's in-memory
 * profile with the child-process renderer. `stand-in` is still read, so a setting left from before
 * Step 50 is named at start-up, where the container refuses it; Step 64 removes it.
 */
export const INTAKE_WIRINGS = ["stand-in", "unit"] as const;
/** A C8 wiring. */
export type IntakeWiring = (typeof INTAKE_WIRINGS)[number];
/** The wiring when DOCUMENT_INTAKE_WIRING is unset: the unit since code-generation Step 50. */
export const DEFAULT_INTAKE_WIRING: IntakeWiring = "unit";

/** Reads DOCUMENT_INTAKE_WIRING; any other value is refused, naming the variable only. */
export function readIntakeWiring(env: IntakeEnv): Result<IntakeWiring> {
  const raw = env.DOCUMENT_INTAKE_WIRING ?? "";
  if (raw === "") return ok(DEFAULT_INTAKE_WIRING);
  if (!(INTAKE_WIRINGS as readonly string[]).includes(raw)) {
    return fail("VALIDATION_FAILED", "DOCUMENT_INTAKE_WIRING must be stand-in or unit");
  }
  return ok(raw as IntakeWiring);
}

/** An object-store credential, as the S3 client takes it. Never logged. */
export interface IntakeFileCredential {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

/** How the app reaches the renderer (security-design section 6): its three forms. */
export const INTAKE_RENDERER_TRANSPORTS = ["child", "socket", "container"] as const;
/** A renderer form. */
export type IntakeRendererTransportKind = (typeof INTAKE_RENDERER_TRANSPORTS)[number];

/** The renderer permit count at start (scalability-design section 2, Q2 C). */
export const DEFAULT_PERMITS = 4;
/** The most permits a configuration may name: well above the step-up figure of 6. */
export const MAX_PERMITS = 16;

/** The document-intake configuration of one process, read once at start-up. */
export interface IntakeConfig {
  readonly process: IntakeProcess;
  /** The database URL this process holds (`di_web` or `di_worker`), if any. */
  readonly databaseUrl?: string;
  /** The object-store credential this process holds, if any. */
  readonly fileCredential?: IntakeFileCredential;
  readonly s3?: { readonly endpoint: string; readonly region: string; readonly bucket: string };
  /** The bucket's planned quota in bytes, for the 80% alert (observability-design section 2). */
  readonly bucketQuotaBytes?: number;
  readonly renderer: {
    readonly transport: IntakeRendererTransportKind;
    readonly socket?: string;
  };
  /** The permit count, checked against the permit rows at start-up (never used to size them). */
  readonly permits: number;
  /** The probe session's secret (web only, R-06). Never logged. */
  readonly probeToken?: string;
  /** The closed beta switch: off by default, refused on in the launch profile (BR8.6, NFR8.7). */
  readonly betaEnabled: boolean;
}

/** The environment as start-up reads it. */
export type IntakeEnv = Readonly<Record<string, string | undefined>>;

const present = (env: IntakeEnv, name: string) => (env[name] ?? "") !== "";

const PROBE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

function wholeNumber(env: IntakeEnv, name: string, max: number): Result<number | undefined> {
  const raw = env[name];
  if (raw === undefined || raw === "") return ok(undefined);
  if (!/^[1-9]\d{0,15}$/.test(raw) || Number(raw) > max) {
    return fail("VALIDATION_FAILED", `${name} is not an allowed whole number`);
  }
  return ok(Number(raw));
}

function readCredentials(
  env: IntakeEnv,
  kind: IntakeProcess,
): Result<{ databaseUrl?: string; fileCredential?: IntakeFileCredential }> {
  for (const other of INTAKE_PROCESSES) {
    if (other === kind) continue;
    const fileEnv = intakeFileCredentialEnv(other);
    for (const name of [INTAKE_DATABASE_URL_ENV[other], fileEnv.id, fileEnv.secret]) {
      if (present(env, name)) {
        return fail("VALIDATION_FAILED", `${name} is not needed by the ${kind} process`);
      }
    }
  }
  const mine = intakeFileCredentialEnv(kind);
  const hasId = present(env, mine.id);
  if (hasId !== present(env, mine.secret)) {
    return fail("VALIDATION_FAILED", `${mine.id} and ${mine.secret} come together`);
  }
  const urlName = INTAKE_DATABASE_URL_ENV[kind];
  return ok({
    ...(present(env, urlName) ? { databaseUrl: env[urlName]! } : {}),
    ...(hasId
      ? { fileCredential: { accessKeyId: env[mine.id]!, secretAccessKey: env[mine.secret]! } }
      : {}),
  });
}

function readRenderer(env: IntakeEnv): Result<IntakeConfig["renderer"]> {
  const raw = env.DOCUMENT_INTAKE_RENDERER_TRANSPORT ?? "child";
  if (!(INTAKE_RENDERER_TRANSPORTS as readonly string[]).includes(raw)) {
    return fail(
      "VALIDATION_FAILED",
      "DOCUMENT_INTAKE_RENDERER_TRANSPORT must be child, socket or container",
    );
  }
  const socket = env.DOCUMENT_INTAKE_RENDERER_SOCKET;
  if (raw === "socket" && !(socket && socket.startsWith("/"))) {
    return fail("VALIDATION_FAILED", "DOCUMENT_INTAKE_RENDERER_SOCKET must be an absolute path");
  }
  if (raw !== "socket" && present(env, "DOCUMENT_INTAKE_RENDERER_SOCKET")) {
    return fail("VALIDATION_FAILED", "DOCUMENT_INTAKE_RENDERER_SOCKET is only for the socket form");
  }
  const transport = raw as IntakeRendererTransportKind;
  return ok({ transport, ...(transport === "socket" ? { socket } : {}) });
}

function readBeta(env: IntakeEnv, profile: BuildProfile): Result<boolean> {
  const raw = env.DOCUMENT_INTAKE_BETA ?? "";
  if (!["", "0", "1"].includes(raw)) {
    return fail("VALIDATION_FAILED", "DOCUMENT_INTAKE_BETA must be 1 or 0");
  }
  if (raw === "1" && profile === "launch") {
    return fail("VALIDATION_FAILED", "the closed beta is refused in the launch profile (BR8.6)");
  }
  return ok(raw === "1");
}

/**
 * Reads the document-intake configuration (ground rules; security-design sections 1, 14 and 15).
 * Refuses, naming the variable only: an unknown process kind; the migration URL; any credential of
 * the other process; half an object-store credential; the probe token on the worker or in a bad
 * form; half the bucket variables; a bad quota or permit count; a socket form with no absolute
 * socket path; the beta switch on in the launch profile.
 */
export function readIntakeConfig(env: IntakeEnv, profile: BuildProfile): Result<IntakeConfig> {
  const processRaw = env.DOCUMENT_INTAKE_PROCESS ?? "web";
  if (!(INTAKE_PROCESSES as readonly string[]).includes(processRaw)) {
    return fail("VALIDATION_FAILED", "DOCUMENT_INTAKE_PROCESS must be web or worker");
  }
  const kind = processRaw as IntakeProcess;
  if (present(env, INTAKE_MIGRATION_URL_ENV)) {
    return fail("VALIDATION_FAILED", `${INTAKE_MIGRATION_URL_ENV} is for the migration step only`);
  }
  const credentials = readCredentials(env, kind);
  if (!credentials.ok) return credentials;
  const token = env[INTAKE_PROBE_TOKEN_ENV];
  if (present(env, INTAKE_PROBE_TOKEN_ENV)) {
    if (kind !== "web") {
      return fail("VALIDATION_FAILED", `${INTAKE_PROBE_TOKEN_ENV} is not needed by the worker`);
    }
    if (!PROBE_TOKEN_PATTERN.test(token!)) {
      return fail("VALIDATION_FAILED", `${INTAKE_PROBE_TOKEN_ENV} is not in the expected form`);
    }
  }
  const s3Count = INTAKE_S3_ENV.filter((name) => present(env, name)).length;
  if (s3Count !== 0 && s3Count !== INTAKE_S3_ENV.length) {
    return fail(
      "VALIDATION_FAILED",
      "the three DOCUMENT_INTAKE_S3 and bucket variables come together",
    );
  }
  const quota = wholeNumber(env, "DOCUMENT_INTAKE_BUCKET_QUOTA_BYTES", Number.MAX_SAFE_INTEGER);
  if (!quota.ok) return quota;
  const permits = wholeNumber(env, "DOCUMENT_INTAKE_PERMITS", MAX_PERMITS);
  if (!permits.ok) return permits;
  const renderer = readRenderer(env);
  if (!renderer.ok) return renderer;
  const beta = readBeta(env, profile);
  if (!beta.ok) return beta;
  return ok({
    process: kind,
    ...credentials.value,
    ...(s3Count
      ? {
          s3: {
            endpoint: env.DOCUMENT_INTAKE_S3_ENDPOINT!,
            region: env.DOCUMENT_INTAKE_S3_REGION!,
            bucket: env.DOCUMENT_INTAKE_BUCKET!,
          },
        }
      : {}),
    ...(quota.value !== undefined ? { bucketQuotaBytes: quota.value } : {}),
    renderer: renderer.value,
    permits: permits.value ?? DEFAULT_PERMITS,
    ...(present(env, INTAKE_PROBE_TOKEN_ENV) ? { probeToken: token! } : {}),
    betaEnabled: beta.value,
  });
}

/**
 * The permit count check at start-up (scalability-design section 2): the configured count must equal
 * the permit rows the record store holds, so a step-up changes both together.
 */
export function checkPermitRows(config: Pick<IntakeConfig, "permits">, rows: number): Result<void> {
  if (rows !== config.permits) {
    return fail("VALIDATION_FAILED", "DOCUMENT_INTAKE_PERMITS does not match the permit rows");
  }
  return ok(undefined);
}
