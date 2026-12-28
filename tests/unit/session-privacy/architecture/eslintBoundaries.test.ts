// session-privacy code-generation Step 41: the ESLint blocks of Steps 1 and 41 (security-design
// sections 2 and 8; logical-components section 4; NFR7.2, NFR7.10, NFR14.7, NFR21.1; NFR Design
// R-17), tested by running ESLint on fixture texts as if they were files of the repository: the
// worker client outside the sweep, the sweep from the app, a named `pg` statement in the unit or in
// contracts/server/store and a usage-reporting package are each refused, and a correct file is not.
// Fixtures are `.txt` so no other tool reads them as code (the case-processing precedent).
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

interface LintMessage {
  rule: string | null;
  severity: number;
  message: string;
}

const FIXTURES = path.join(process.cwd(), "tests/fixtures/lint/session-privacy");

function lint(filePath: string, fixture: string): Promise<LintMessage[]> {
  const text = readFileSync(path.join(FIXTURES, fixture), "utf8");
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "node_modules/eslint/bin/eslint.js",
        "--stdin",
        "--stdin-filename",
        filePath,
        "--format",
        "json",
      ],
      { cwd: process.cwd() },
    );
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("error", reject);
    child.on("close", () => {
      try {
        const report = JSON.parse(out) as {
          messages: { ruleId: string | null; severity: number; message: string }[];
        }[];
        resolve(
          report[0]!.messages.map((m) => ({
            rule: m.ruleId,
            severity: m.severity,
            message: m.message,
          })),
        );
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(text);
  });
}

const BOUNDARY_RULES = new Set(["no-restricted-imports", "no-restricted-syntax"]);
const boundaryErrors = (messages: LintMessage[]) =>
  messages.filter((m) => m.severity === 2 && m.rule !== null && BOUNDARY_RULES.has(m.rule));

jest.setTimeout(180_000);

const SERVICE_FILE = "units/session-privacy/service/fixture.ts";
const ENDING_FILE = "units/session-privacy/ending/fixture.ts";
const SWEEP_FILE = "units/session-privacy/sweep/fixture.ts";
const STORE_PG_FILE = "units/session-privacy/store/pg/fixture.ts";
const SHARED_STORE_FILE = "contracts/server/store/fixture.ts";
const APP_ROUTE = "app/api/session/fixture/route.ts";
const STAND_IN_FILE = "contracts/standins/fixture.ts";
const OTHER_SCRIPT = "scripts/session-privacy/fixture.ts";
const OPERATOR_COMMAND = "scripts/session-privacy/stuck-endings.ts";

describe("session-privacy boundaries (Step 1 and Step 41 ESLint blocks)", () => {
  const refused: [string, string, string, RegExp][] = [
    [
      "the worker client in the service",
      "import-worker-client.ts.txt",
      SERVICE_FILE,
      /session_privacy_worker client/,
    ],
    [
      "the worker client in the ending runner",
      "import-worker-client.ts.txt",
      ENDING_FILE,
      /session_privacy_worker client/,
    ],
    [
      "the worker client from the app",
      "import-worker-client.ts.txt",
      APP_ROUTE,
      /session_privacy_worker client/,
    ],
    [
      "the worker client in another session-privacy script",
      "import-worker-client.ts.txt",
      OTHER_SCRIPT,
      /session_privacy_worker client/,
    ],
    [
      "the sweep from the app",
      "import-sweep.ts.txt",
      APP_ROUTE,
      /never imports the session-privacy sweep/,
    ],
    [
      "the sweep from the contracts stand-ins",
      "import-sweep.ts.txt",
      STAND_IN_FILE,
      /never imports the session-privacy sweep/,
    ],
    ["a named pg statement in store/pg", "named-query.ts.txt", STORE_PG_FILE, /named pg statement/],
    [
      "a named pg statement in contracts/server/store",
      "named-query.ts.txt",
      SHARED_STORE_FILE,
      /named pg statement/,
    ],
    [
      "a named pg statement built as a config object",
      "named-query-config.ts.txt",
      STORE_PG_FILE,
      /named pg statement/,
    ],
    [
      "a usage-reporting package in the unit",
      "import-usage-reporting.ts.txt",
      SERVICE_FILE,
      /usage-reporting|usage reporting/i,
    ],
    [
      "a usage-reporting package in the operator scripts",
      "import-usage-reporting.ts.txt",
      OPERATOR_COMMAND,
      /usage-reporting|usage reporting/i,
    ],
  ];

  it.each(refused)("refuses %s", async (_what, fixture, file, message) => {
    const errors = boundaryErrors(await lint(file, fixture));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toMatch(message);
  });

  it.each<[string, string, string]>([
    ["a correct store file with unnamed statements", "allowed.ts.txt", STORE_PG_FILE],
    ["a correct shared-store file", "allowed.ts.txt", SHARED_STORE_FILE],
    ["the worker client inside the sweep", "import-worker-client.ts.txt", SWEEP_FILE],
    ["the worker client in an operator command", "import-worker-client.ts.txt", OPERATOR_COMMAND],
  ])("allows %s", async (_what, fixture, file) => {
    expect(boundaryErrors(await lint(file, fixture))).toEqual([]);
  });

  it("leaves named statements alone outside the session stores", async () => {
    // The rule is scoped to the stores the pooler carries; other units keep their own choices.
    const errors = boundaryErrors(
      await lint("units/case-processing/store/pg/fixture.ts", "named-query.ts.txt"),
    );
    expect(errors.filter((m) => /named pg statement/.test(m.message))).toEqual([]);
  });
});
