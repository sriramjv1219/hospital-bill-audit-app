// The Trivy image-scan check (bill-analysis Infrastructure Design R-09; team practice): high and
// critical findings in the reader image fail the check unless accepted in
// security/accepted-findings.json under "trivy:<vulnerability ID>:<package>" with a reason and an
// expiry within 90 days; medium and lower findings are listed without failing.
import { readFile } from "node:fs/promises";
import { loadAcceptedFindings, todayUtc } from "./accepted-findings.mjs";

export const BLOCKING_SEVERITIES = new Set(["HIGH", "CRITICAL"]);

/** The accepted-findings ID of a Trivy finding. */
export function trivyFindingId(vulnerability) {
  return `trivy:${vulnerability.VulnerabilityID}:${vulnerability.PkgName}`;
}

/** Every vulnerability in a Trivy JSON report, with its target. */
export function vulnerabilitiesOf(report) {
  if (report === null || typeof report !== "object" || !Array.isArray(report.Results)) {
    throw new TypeError("not a Trivy JSON report (no Results list)");
  }
  return report.Results.flatMap((result) =>
    (result.Vulnerabilities ?? []).map((v) => ({ ...v, Target: result.Target })),
  );
}

/** Splits findings into blocking, accepted and reported (medium and lower). */
export function classify(vulnerabilities, accepted) {
  const blocking = [];
  const acceptedHits = [];
  const reported = [];
  for (const v of vulnerabilities) {
    const severity = String(v.Severity ?? "UNKNOWN").toUpperCase();
    if (!BLOCKING_SEVERITIES.has(severity)) reported.push(v);
    else if (accepted.has(trivyFindingId(v))) acceptedHits.push(v);
    else blocking.push(v);
  }
  return { blocking, accepted: acceptedHits, reported };
}

/**
 * Command-line entry: `check-trivy <trivy-results.json> [accepted-findings.json]`.
 * @param {string[]} argv
 * @param {Pick<Console, "log" | "error">} [out]
 * @param {string} [today]
 * @param {Record<string, string | undefined>} [env]
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, out = console, today = todayUtc(), env = process.env) {
  const [reportFile, acceptedFile = "security/accepted-findings.json"] = argv;
  if (!reportFile) {
    out.error("check-trivy: usage: check-trivy <trivy-results.json> [accepted-findings.json]");
    return 2;
  }
  let vulnerabilities;
  try {
    vulnerabilities = vulnerabilitiesOf(JSON.parse(await readFile(reportFile, "utf8")));
  } catch (error) {
    out.error(`check-trivy: cannot read ${reportFile}: ${error.message}`);
    return 2;
  }
  const acceptedFindings = await loadAcceptedFindings(acceptedFile, today);
  for (const problem of acceptedFindings.problems) out.error(`check-trivy: ${problem}`);
  const result = classify(vulnerabilities, acceptedFindings.accepted);
  for (const v of result.reported)
    out.log(`check-trivy: reported ${v.Severity} ${trivyFindingId(v)}`);
  for (const v of result.accepted)
    out.log(`check-trivy: accepted ${v.Severity} ${trivyFindingId(v)}`);
  for (const v of result.blocking)
    out.error(`check-trivy: blocking ${v.Severity} ${trivyFindingId(v)}`);
  // In GitHub Actions, also post each blocking finding as an annotation, so the findings are
  // readable from the pull request's check summary without opening the job log.
  if (env.GITHUB_ACTIONS === "true") {
    for (const v of result.blocking)
      out.log(`::error title=Trivy ${v.Severity}::${trivyFindingId(v)} in ${v.Target ?? "image"}`);
  }
  if (result.blocking.length > 0 || acceptedFindings.problems.length > 0) return 1;
  out.log(
    `check-trivy: no unaccepted high or critical image findings (${vulnerabilities.length} total).`,
  );
  return 0;
}
