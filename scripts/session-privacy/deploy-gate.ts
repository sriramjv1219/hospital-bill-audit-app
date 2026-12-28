// The one deploy entry for the session server (code-generation Step 49; cicd-pipeline sections 3, 4
// and 6; Infrastructure Design R-01, R-05). The merge-triggered staging deploy job and the
// production release job both call this script, and nothing else, before the new app and worker
// start. It runs, in order, and stops at the first failure:
//
//   1. the configuration check, `--phase pre-migration` (the server settings, Q3 A): a wrong copy or
//      logging setting stops the deploy before any session data is written;
//   2. the shared migration step: document-intake, case-processing, session-privacy, then each owner
//      schema's sequence (session-privacy first, because each owner grants `remove_expired()` to
//      `session_privacy_worker`, which session-privacy's migration creates), each under its own
//      migration login;
//   3. the configuration check, `--phase post-migration` (the role rights, with R-01's rollback rule).
//
// On any failure the new app and worker are not started and the previous release keeps serving.
// Each step is handed only its own credential, so every step's own refusal of other credentials
// holds. Until the CI Pipeline stage writes the deploy jobs (with hosting), this runs only in tests:
//
//   SESSION_PRIVACY_CHECK_DATABASE_URL=... DOCUMENT_INTAKE_MIGRATION_DATABASE_URL=... \
//   CASE_PROCESSING_MIGRATION_DATABASE_URL=... SESSION_PRIVACY_MIGRATION_DATABASE_URL=... \
//   SESSION_FEEDBACK_INSIGHTS_MIGRATION_DATABASE_URL=... npx tsx --conditions=react-server \
//     --import ./scripts/lib/server-only-hook.mjs scripts/session-privacy/deploy-gate.ts --profile launch
//
// It prints the check reports and one line per migration step: names and counts only, never a
// credential or a row.
import path from "node:path";
import { applyMigrations, readMigrations } from "@/contracts/server/store/migrate";
import { ownerMigrationPlan } from "@/contracts/server/store/ownerSchemaTemplate";
import { MIGRATION_DATABASE_URL_ENV as CP_MIGRATION_ENV } from "@/units/case-processing/config";
import { INTAKE_MIGRATION_URL_ENV } from "@/units/document-intake/config";
import {
  CHECK_DATABASE_URL_ENV,
  CHECK_REPLICA_URLS_ENV,
  MIGRATION_DATABASE_URL_ENV,
} from "@/units/session-privacy/config";
import { migrateCommand as migrateCaseProcessing } from "../case-processing/migrate";
import { migrateCommand as migrateDocumentIntake } from "../document-intake/migrate";
import {
  CHECK_PROFILES,
  configCheckCommand,
  type CheckPhase,
  type CheckProfile,
} from "./config-check";
import { migrateCommand as migrateSessionPrivacy } from "./migrate";
import { OWNER_SCHEMAS } from "./owner-migration";

type Env = Readonly<Record<string, string | undefined>>;

/** One migration sequence of the shared migration step. */
export interface MigrationStep {
  readonly label: string;
  /** The one environment name this step reads. */
  readonly env: string;
  /** Applies the sequence; answers the line it prints. Throws on failure. */
  run(env: Env): Promise<string>;
}

/** The migration login of an owner schema, by the infrastructure naming: `<SCHEMA>_MIGRATION_DATABASE_URL`. */
export function ownerMigrationEnv(schema: string): string {
  return `${schema.toUpperCase()}_MIGRATION_DATABASE_URL`;
}

/** Each owner schema's migration sequence (after session-privacy's). */
export function ownerSteps(): MigrationStep[] {
  return OWNER_SCHEMAS.map(({ schema, dir }) => {
    const label = path.basename(dir);
    const env = ownerMigrationEnv(schema);
    return {
      label,
      env,
      run: async (stepEnv: Env) => {
        const url = stepEnv[env];
        if (!url) throw new Error(`migrate: set ${env} (from the secret store)`);
        const plan = ownerMigrationPlan(schema, label);
        const report = await applyMigrations(
          url,
          plan,
          readMigrations(path.join(process.cwd(), dir), plan),
        );
        return `${label} migrate: applied ${report.applied.length} (${report.applied.join(", ") || "none"}); already applied ${report.alreadyApplied.length}`;
      },
    };
  });
}

/** session-privacy's own sequences: its schema, then each owner schema. */
export function sessionSteps(): MigrationStep[] {
  return [
    { label: "session-privacy", env: MIGRATION_DATABASE_URL_ENV, run: migrateSessionPrivacy },
    ...ownerSteps(),
  ];
}

/** The whole shared migration step, in its order (cicd-pipeline section 4). */
export function sharedMigrationSteps(): MigrationStep[] {
  return [
    { label: "document-intake", env: INTAKE_MIGRATION_URL_ENV, run: migrateDocumentIntake },
    { label: "case-processing", env: CP_MIGRATION_ENV, run: migrateCaseProcessing },
    ...sessionSteps(),
  ];
}

/** One phase of the configuration check, given only the check's own variables. */
export type CheckRunner = (
  profile: CheckProfile,
  phase: CheckPhase,
  env: Env,
) => Promise<{ text: string; exitCode: number }>;

const defaultCheck: CheckRunner = (profile, phase, env) =>
  configCheckCommand(["--profile", profile, "--phase", phase], env);

/** What the gate did: each step's line, and where it stopped. */
export interface DeployGateReport {
  readonly passed: boolean;
  /** The step that failed: `pre-migration`, a migration label, or `post-migration`. */
  readonly stoppedAt?: string;
  readonly lines: readonly string[];
}

/** Only the named variables of `env`, so each step sees its own credential and nothing else. */
export function only(env: Env, names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of names) {
    const value = env[name];
    if (value !== undefined && value !== "") out[name] = value;
  }
  return out;
}

/** Runs the gate: pre-migration check, the migration step, post-migration check. Never throws. */
export async function deployGate(input: {
  readonly profile: CheckProfile;
  readonly env: Env;
  readonly migrations?: readonly MigrationStep[];
  readonly check?: CheckRunner;
}): Promise<DeployGateReport> {
  const check = input.check ?? defaultCheck;
  const steps = input.migrations ?? sharedMigrationSteps();
  const checkEnv = only(input.env, [CHECK_DATABASE_URL_ENV, CHECK_REPLICA_URLS_ENV]);
  const lines: string[] = [];
  const stop = (stoppedAt: string): DeployGateReport => ({ passed: false, stoppedAt, lines });

  const pre = await check(input.profile, "pre-migration", checkEnv);
  lines.push(pre.text);
  if (pre.exitCode !== 0) return stop("pre-migration");

  for (const step of steps) {
    try {
      lines.push(await step.run(only(input.env, [step.env])));
    } catch (error) {
      // A migration error names the file or the setting, never a credential.
      const reason = error instanceof Error ? error.message : "failed";
      lines.push(
        `${step.label} migrate: FAILED (${reason.replace(/postgres(ql)?:\/\/\S+/g, "[url]")})`,
      );
      return stop(step.label);
    }
  }

  const post = await check(input.profile, "post-migration", checkEnv);
  lines.push(post.text);
  if (post.exitCode !== 0) return stop("post-migration");
  return { passed: true, lines };
}

/** Reads `--profile`; `launch` when absent. */
export function gateProfile(args: readonly string[]): CheckProfile | undefined {
  const at = args.indexOf("--profile");
  if (at < 0) return "launch";
  const value = args[at + 1];
  return CHECK_PROFILES.includes(value as CheckProfile) ? (value as CheckProfile) : undefined;
}

// tsx runs these files as CommonJS (the package has no "type": "module"), so there is no top-level await.
/* istanbul ignore next -- the command-line entry; deployGate is tested */
if (require.main === module) {
  const profile = gateProfile(process.argv.slice(2));
  if (!profile) {
    console.error("usage: deploy-gate [--profile ci|launch]");
    process.exitCode = 2;
  } else {
    deployGate({ profile, env: process.env })
      .then((report) => {
        for (const line of report.lines) console.log(line);
        console.log(
          report.passed
            ? "session-privacy deploy gate passed"
            : `session-privacy deploy gate stopped at ${report.stoppedAt}`,
        );
        process.exitCode = report.passed ? 0 : 1;
      })
      .catch(() => {
        console.error("deploy-gate: failed");
        process.exitCode = 1;
      });
  }
}
