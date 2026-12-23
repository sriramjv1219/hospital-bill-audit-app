// The release gate's header-check step (internal-ui code-generation Step 51; cicd-pipeline section
// 3; D1 R-10). The release workflow, built with hosting, downloads `header-check.json` from the
// latest run of `internal-ui-header-check.yml` and runs this step: it passes only when staging's
// result is `passed`. `not-run` (no address yet, or the check never ran) and `failed` both fail the
// release, as does a missing or unreadable file.
//   npx tsx scripts/internal-ui/release-gate-header.ts header-check.json
import { readFileSync } from "node:fs";

/** The gate's answer and why. */
export interface GateAnswer {
  readonly pass: boolean;
  readonly reason: string;
}

/** The gate on the text of a result file; `environment` is staging unless named. */
export function gateOf(text: string | undefined, environment = "staging"): GateAnswer {
  if (text === undefined) return { pass: false, reason: "no header-check result was found" };
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return { pass: false, reason: "the header-check result is not valid JSON" };
  }
  const envs = (file as { environments?: Record<string, { result?: unknown }> } | null)
    ?.environments;
  const result = envs?.[environment]?.result;
  if (result === "passed") return { pass: true, reason: `${environment}: header check passed` };
  if (result === "failed") return { pass: false, reason: `${environment}: header check failed` };
  if (result === "not-run") return { pass: false, reason: `${environment}: header check not run` };
  return { pass: false, reason: `${environment}: no header-check result` };
}

/** Reads a file, or undefined when it cannot be read. */
export function readResult(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/* istanbul ignore next -- the command-line entry; gateOf and readResult are tested */
if (require.main === module) {
  const answer = gateOf(readResult(process.argv[2] ?? "header-check.json"));
  console.log(answer.pass ? answer.reason : `::error::${answer.reason}`);
  process.exitCode = answer.pass ? 0 : 1;
}
