// CodeQL results gate (team practice, Code Style; code-generation Q1 and Q1a).
// Reads CodeQL's SARIF results and fails on any finding with a security severity of
// 7.0 or above (high and critical). Medium and lower findings, and findings with no
// security severity, are listed but do not fail. A finding is let through only when
// security/accepted-findings.json holds a valid, unexpired entry with its exact ID.
//
// Finding ID: "<ruleId>:<file path>", for example "js/sql-injection:app/api/x/route.ts".
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import { loadAcceptedFindings, todayUtc } from "./accepted-findings.mjs";

/** Security severity at or above which a finding blocks the merge. */
export const BLOCKING_SEVERITY = 7.0;
const MEDIUM_SEVERITY = 4.0;

/** Maps a numeric security severity to CodeQL's band name. */
export function severityBand(score) {
  if (score === null) return "none";
  if (score >= 9.0) return "critical";
  if (score >= BLOCKING_SEVERITY) return "high";
  if (score >= MEDIUM_SEVERITY) return "medium";
  return "low";
}

function parseSeverity(value) {
  if (value === undefined || value === null || value === "") return null;
  const score = Number(value);
  return Number.isFinite(score) ? score : null;
}

/** Collects rule ID -> security severity from a run's driver and extensions. */
function ruleSeverities(run) {
  const map = new Map();
  const components = [run?.tool?.driver, ...(run?.tool?.extensions ?? [])];
  for (const component of components) {
    for (const rule of component?.rules ?? []) {
      const score = parseSeverity(rule?.properties?.["security-severity"]);
      if (typeof rule?.id === "string") map.set(rule.id, score);
    }
  }
  return map;
}

function resultRuleId(result) {
  if (typeof result?.ruleId === "string") return result.ruleId;
  if (typeof result?.rule?.id === "string") return result.rule.id;
  return "unknown-rule";
}

function resultPath(result) {
  const location = result?.locations?.[0]?.physicalLocation;
  return location?.artifactLocation?.uri ?? "unknown-file";
}

function resultLine(result) {
  return result?.locations?.[0]?.physicalLocation?.region?.startLine ?? null;
}

/**
 * Turns SARIF documents into a flat list of findings.
 * Results whose baselineState is "absent" (already fixed) are left out. In-file
 * suppressions are not honoured: only security/accepted-findings.json can accept one.
 * @param {object[]} documents parsed SARIF documents
 */
export function extractFindings(documents) {
  const findings = [];
  for (const doc of documents) {
    if (doc === null || typeof doc !== "object" || !Array.isArray(doc.runs)) {
      throw new TypeError("not a SARIF document (no runs list)");
    }
    for (const run of doc.runs) {
      const severities = ruleSeverities(run);
      for (const result of run?.results ?? []) {
        if (result?.baselineState === "absent") continue;
        const ruleId = resultRuleId(result);
        const filePath = resultPath(result);
        const own = parseSeverity(result?.properties?.["security-severity"]);
        const score = own ?? severities.get(ruleId) ?? null;
        findings.push({
          id: `${ruleId}:${filePath}`,
          ruleId,
          path: filePath,
          line: resultLine(result),
          severity: score,
          band: severityBand(score),
        });
      }
    }
  }
  return findings;
}

/**
 * Splits findings into blocking, accepted and listed-only.
 * @param {ReturnType<typeof extractFindings>} findings
 * @param {Set<string>} acceptedIds IDs of valid, unexpired accepted findings
 */
export function evaluateFindings(findings, acceptedIds) {
  const blocking = [];
  const accepted = [];
  const listed = [];
  for (const finding of findings) {
    const isBlockingSeverity = finding.severity !== null && finding.severity >= BLOCKING_SEVERITY;
    if (!isBlockingSeverity) listed.push(finding);
    else if (acceptedIds.has(finding.id)) accepted.push(finding);
    else blocking.push(finding);
  }
  return { blocking, accepted, listed };
}

/** Reads one SARIF file, or every *.sarif file in a folder. */
export async function readSarifInput(target) {
  const info = await stat(target);
  const files = info.isDirectory()
    ? (await readdir(target))
        .filter((name) => name.endsWith(".sarif"))
        .sort()
        .map((name) => path.join(target, name))
    : [target];
  if (files.length === 0) throw new Error(`no .sarif files in ${target}`);
  const documents = [];
  for (const file of files) documents.push(JSON.parse(await readFile(file, "utf8")));
  return documents;
}

function describe(finding) {
  const where = finding.line === null ? finding.path : `${finding.path}:${finding.line}`;
  const score = finding.severity === null ? "no security severity" : `${finding.severity}`;
  return `${finding.band} (${score}) ${finding.ruleId} at ${where} [id ${finding.id}]`;
}

/**
 * Command-line entry: `check-codeql-sarif <sarif file or folder> [accepted-findings.json]`.
 * @param {string[]} argv
 * @param {{ log: (msg: string) => void, error: (msg: string) => void }} [out]
 * @param {string} [today] "YYYY-MM-DD"
 * @param {Record<string, string | undefined>} [env]
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, out = console, today = todayUtc(), env = process.env) {
  const [target, acceptedFile = "security/accepted-findings.json"] = argv;
  if (!target) {
    out.error("check-codeql-sarif: usage: check-codeql-sarif <sarif file or folder> [accepted]");
    return 2;
  }
  let findings;
  let acceptance;
  try {
    findings = extractFindings(await readSarifInput(target));
    acceptance = await loadAcceptedFindings(acceptedFile, today);
  } catch (error) {
    out.error(`check-codeql-sarif: cannot read the results: ${error.message}`);
    return 2;
  }
  for (const problem of acceptance.problems) {
    out.error(`check-codeql-sarif: ignored accepted-findings entry: ${problem}`);
  }
  const { blocking, accepted, listed } = evaluateFindings(findings, acceptance.accepted);
  for (const finding of listed)
    out.log(`check-codeql-sarif: listed (not blocking): ${describe(finding)}`);
  for (const finding of accepted)
    out.log(`check-codeql-sarif: accepted until expiry: ${describe(finding)}`);
  for (const finding of blocking) out.error(`check-codeql-sarif: BLOCKING: ${describe(finding)}`);
  // In GitHub Actions, also post each blocking finding as an annotation on its file and line, so
  // it is readable from the check summary without opening the job log.
  if (env.GITHUB_ACTIONS === "true") {
    for (const finding of blocking) {
      const where =
        finding.line === null
          ? `file=${finding.path}`
          : `file=${finding.path},line=${finding.line}`;
      out.log(`::error ${where},title=CodeQL ${finding.band}::${describe(finding)}`);
    }
  }
  if (blocking.length > 0) {
    out.error(
      `check-codeql-sarif: ${blocking.length} high or critical finding(s) (security severity ${BLOCKING_SEVERITY} or above).`,
    );
    return 1;
  }
  out.log(`check-codeql-sarif: no blocking findings (${findings.length} result(s) read).`);
  return 0;
}
