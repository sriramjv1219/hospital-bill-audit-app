// Accepted security findings policy (team practice, Code Style): every security
// finding we accept is recorded with a written reason and expires within 90 days.
//
// File shape (security/accepted-findings.json):
//   { "findings": [ { "id", "reason", "acceptedOn", "expiresOn" } ] }
// - id: the finding's identity as the scanner check names it. For CodeQL this is
//   "<ruleId>:<file path>", so one entry never hides the same rule in another file. For a
//   Trivy image finding it is "trivy:<vulnerability ID>:<package>" (bill-analysis
//   Infrastructure Design R-09), so one entry never hides the same advisory in another package.
// - reason: the written reason the finding is accepted (not blank).
// - acceptedOn / expiresOn: calendar dates "YYYY-MM-DD"; expiresOn is after acceptedOn
//   and at most 90 days later. An entry past its expiry fails the check.
import { readFile } from "node:fs/promises";

export const MAX_ACCEPTANCE_DAYS = 90;
const ENTRY_FIELDS = new Set(["id", "reason", "acceptedOn", "expiresOn"]);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** Parses "YYYY-MM-DD" as a UTC day number, or returns null when it is not a real date. */
export function parseCalendarDate(text) {
  if (typeof text !== "string" || !DATE_PATTERN.test(text)) return null;
  const ms = Date.parse(`${text}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== text) return null;
  return ms / DAY_MS;
}

/** Today's date in UTC as "YYYY-MM-DD". */
export function todayUtc(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

/**
 * Checks one entry and returns its problems (empty when the entry is valid and current).
 * @param {unknown} entry
 * @param {number} todayDay UTC day number of today
 */
function entryProblems(entry, todayDay) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    return ["entry is not an object"];
  }
  const problems = [];
  for (const key of Object.keys(entry)) {
    if (!ENTRY_FIELDS.has(key)) problems.push(`unknown field "${key}"`);
  }
  if (typeof entry.id !== "string" || entry.id.trim() === "") problems.push("missing id");
  if (typeof entry.reason !== "string" || entry.reason.trim() === "") {
    problems.push("missing written reason");
  }
  const accepted = parseCalendarDate(entry.acceptedOn);
  const expires = parseCalendarDate(entry.expiresOn);
  if (accepted === null) problems.push("acceptedOn is not a YYYY-MM-DD date");
  if (expires === null) problems.push("expiresOn is not a YYYY-MM-DD date");
  if (accepted !== null && expires !== null) {
    if (expires <= accepted) problems.push("expiresOn is not after acceptedOn");
    if (expires - accepted > MAX_ACCEPTANCE_DAYS) {
      problems.push(`expiry is more than ${MAX_ACCEPTANCE_DAYS} days after acceptance`);
    }
    if (accepted > todayDay) problems.push("acceptedOn is in the future");
  }
  if (expires !== null && expires < todayDay) problems.push(`expired on ${entry.expiresOn}`);
  return problems;
}

/**
 * Validates the whole accepted-findings document.
 * @param {unknown} doc parsed JSON
 * @param {string} today "YYYY-MM-DD"
 * @returns {{ problems: string[], accepted: Set<string> }} `accepted` holds only the IDs
 *   of valid, unexpired entries; an invalid entry never suppresses anything.
 */
export function validateAcceptedFindings(doc, today = todayUtc()) {
  const todayDay = parseCalendarDate(today);
  if (todayDay === null) throw new TypeError(`today must be YYYY-MM-DD, got ${today}`);
  const problems = [];
  const accepted = new Set();
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
    return { problems: ["the file must hold a JSON object"], accepted };
  }
  for (const key of Object.keys(doc)) {
    if (key !== "findings") problems.push(`unknown top-level field "${key}"`);
  }
  if (!Array.isArray(doc.findings)) {
    problems.push('"findings" must be a list');
    return { problems, accepted };
  }
  const seen = new Set();
  doc.findings.forEach((entry, index) => {
    const label = typeof entry?.id === "string" && entry.id ? entry.id : `#${index + 1}`;
    const found = entryProblems(entry, todayDay);
    if (typeof entry?.id === "string" && seen.has(entry.id)) found.push("duplicate id");
    if (typeof entry?.id === "string") seen.add(entry.id);
    for (const problem of found) problems.push(`${label}: ${problem}`);
    if (found.length === 0) accepted.add(entry.id);
  });
  return { problems, accepted };
}

/** Reads and validates an accepted-findings file. A missing file counts as empty. */
export async function loadAcceptedFindings(file, today = todayUtc()) {
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { problems: [], accepted: new Set() };
    throw error;
  }
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (error) {
    return { problems: [`${file} is not valid JSON: ${error.message}`], accepted: new Set() };
  }
  return validateAcceptedFindings(doc, today);
}

/**
 * Command-line entry: validates `argv[0]` (default security/accepted-findings.json).
 * @param {string[]} argv
 * @param {{ log: (msg: string) => void, error: (msg: string) => void }} [out]
 * @param {string} [today] "YYYY-MM-DD"
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, out = console, today = todayUtc()) {
  const file = argv[0] ?? "security/accepted-findings.json";
  let result;
  try {
    result = await loadAcceptedFindings(file, today);
  } catch (error) {
    out.error(`check-accepted-findings: cannot read ${file}: ${error.message}`);
    return 2;
  }
  if (result.problems.length === 0) {
    out.log(`check-accepted-findings: ${result.accepted.size} accepted finding(s), all current.`);
    return 0;
  }
  for (const problem of result.problems) out.error(`check-accepted-findings: ${problem}`);
  out.error(
    "check-accepted-findings: each accepted finding needs an id, a written reason and an expiry within 90 days.",
  );
  return 1;
}
