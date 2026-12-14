// Step 1 and NFR4.1, NFR18.4: the architecture checks are ESLint rules, so they are tested by running
// ESLint on small texts as if they were files of the unit. Each forbidden import is an error, and the
// one place that may make it is not.
import { spawn } from "node:child_process";

function lint(filePath: string, text: string): Promise<{ rule: string | null; message: string }[]> {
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
          messages: { ruleId: string | null; message: string }[];
        }[];
        resolve(report[0].messages.map((m) => ({ rule: m.ruleId, message: m.message })));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(text);
  });
}

const restricted = (messages: { rule: string | null }[]) =>
  messages.filter((m) => m.rule === "no-restricted-imports" || m.rule === "no-restricted-syntax");

jest.setTimeout(120_000);

describe("rules-access import boundaries (plan Step 1; TS-9)", () => {
  const cases: [string, string, string, boolean][] = [
    [
      "imports bill-analysis",
      "units/rules-access/library/x.ts",
      'import { a } from "@/units/bill-analysis/model/billModel";\nexport const b = a;\n',
      true,
    ],
    [
      "imports test-set-quality",
      "units/rules-access/library/x.ts",
      'import { a } from "@/units/test-set-quality/index";\nexport const b = a;\n',
      true,
    ],
    [
      "imports the app",
      "units/rules-access/library/x.ts",
      'import { a } from "@/app/page";\nexport const b = a;\n',
      true,
    ],
    [
      "imports pg outside store",
      "units/rules-access/library/x.ts",
      'import { Pool } from "pg";\nexport const b = Pool;\n',
      true,
    ],
    [
      "imports pg inside store",
      "units/rules-access/store/x.ts",
      'import { Pool } from "pg";\nexport const b = Pool;\n',
      false,
    ],
    [
      "imports openid-client outside auth",
      "units/rules-access/library/x.ts",
      'import * as c from "openid-client";\nexport const b = c;\n',
      true,
    ],
    [
      "imports openid-client inside auth",
      "units/rules-access/auth/x.ts",
      'import * as c from "openid-client";\nexport const b = c;\n',
      false,
    ],
    [
      "imports pino",
      "units/rules-access/library/x.ts",
      'import pino from "pino";\nexport const b = pino;\n',
      true,
    ],
    [
      "makes an ID outside the contracts unit",
      "units/rules-access/library/x.ts",
      'import { randomBytes } from "node:crypto";\nexport const b = randomBytes;\n',
      true,
    ],
    [
      "hashes with node:crypto",
      "units/rules-access/library/x.ts",
      'import { createHash } from "node:crypto";\nexport const b = createHash;\n',
      false,
    ],
    [
      "imports setCheckLive from bill-analysis",
      "units/bill-analysis/x.ts",
      'import { setCheckLive } from "@/units/rules-access/changes/promotion";\nexport const b = setCheckLive;\n',
      true,
    ],
    [
      "imports setCheckLive from the app",
      "app/x.ts",
      'import { setCheckLive } from "@/units/rules-access/changes/promotion";\nexport const b = setCheckLive;\n',
      true,
    ],
    [
      "re-exports setCheckLive from rules-access",
      "units/rules-access/library/x.ts",
      'export { setCheckLive } from "../changes/promotion";\n',
      true,
    ],
    [
      // test-set-quality code-generation Step 1: the allowance is narrowed to promotion/, and the
      // unit imports only contracts, so setCheckLive reaches it through the C13 interface.
      "imports setCheckLive from test-set-quality outside promotion/",
      "units/test-set-quality/x.ts",
      'import { setCheckLive } from "@/units/rules-access/changes/promotion";\nexport const b = setCheckLive;\n',
      true,
    ],
  ];

  // Lint every text at once: one child process each, run side by side.
  let results: Map<string, number>;
  beforeAll(async () => {
    const all = await Promise.all(
      cases.map(
        async ([name, file, text]) => [name, restricted(await lint(file, text)).length] as const,
      ),
    );
    results = new Map(all);
  });

  it.each(cases)("%s", (name, _file, _text, forbidden) => {
    expect((results.get(name) ?? 0) > 0).toBe(forbidden);
  });
});
