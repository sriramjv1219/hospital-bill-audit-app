// case-processing code-generation Step 43: the import boundaries of Step 1 (security-design sections
// 1 and 8; NFR7.2, NFR7.7, NFR21.1; TS-3; cicd-pipeline stage 3), tested by running ESLint on
// fixture texts as if they were files of the repository: the cp_job client outside the worker, the
// worker entry point from the app, a usage-reporting package, `pg` outside store/pg and another unit
// are each refused, and a correct file is not. Fixtures are `.txt` so no other tool reads them as
// code (the internal-ui precedent, tests/unit/internal-ui/eslintConfig.test.ts).
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

interface LintMessage {
  rule: string | null;
  severity: number;
  message: string;
}

const FIXTURES = path.join(process.cwd(), "tests/fixtures/lint/case-processing");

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

const importErrors = (messages: LintMessage[]) =>
  messages.filter((m) => m.severity === 2 && m.rule === "no-restricted-imports");

jest.setTimeout(180_000);

const OPERATIONS_FILE = "units/case-processing/operations/fixture.ts";
const WORKER_FILE = "units/case-processing/worker/fixture.ts";
const STORE_PG_FILE = "units/case-processing/store/pg/fixture.ts";
const APP_ROUTE = "app/api/processing/fixture/route.ts";
const STAND_IN_FILE = "contracts/standins/fixture.ts";

describe("case-processing import boundaries (Step 1 ESLint blocks)", () => {
  const refused: [string, string, string, RegExp][] = [
    [
      "the cp_job client outside the worker",
      "import-job-client.ts.txt",
      OPERATIONS_FILE,
      /cp_job client/,
    ],
    ["the cp_job client from the app", "import-job-client.ts.txt", APP_ROUTE, /cp_job client/],
    [
      "the worker entry point from the app",
      "import-worker-main.ts.txt",
      APP_ROUTE,
      /worker entry point/,
    ],
    [
      "the worker entry point from the contracts stand-ins",
      "import-worker-main.ts.txt",
      STAND_IN_FILE,
      /worker entry point/,
    ],
    [
      "a usage-reporting package in the unit",
      "import-usage-reporting.ts.txt",
      OPERATIONS_FILE,
      /usage-reporting|usage reporting/i,
    ],
    [
      "a usage-reporting package in the worker",
      "import-usage-reporting.ts.txt",
      WORKER_FILE,
      /usage-reporting|usage reporting/i,
    ],
    ["pg outside store/pg", "import-pg.ts.txt", OPERATIONS_FILE, /store\/pg may import pg/],
    ["another unit", "import-other-unit.ts.txt", OPERATIONS_FILE, /imports only contracts/],
  ];

  it.each(refused)("refuses %s", async (_what, fixture, file, message) => {
    const errors = importErrors(await lint(file, fixture));
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toMatch(message);
  });

  it.each<[string, string, string]>([
    ["a correct file of the unit", "allowed.ts.txt", OPERATIONS_FILE],
    ["the cp_job client inside the worker", "import-job-client.ts.txt", WORKER_FILE],
    ["pg inside store/pg", "import-pg.ts.txt", STORE_PG_FILE],
  ])("allows %s", async (_what, fixture, file) => {
    expect(importErrors(await lint(file, fixture))).toEqual([]);
  });
});
