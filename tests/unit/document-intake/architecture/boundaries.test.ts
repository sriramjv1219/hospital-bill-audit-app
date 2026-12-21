// Step 1 (TS-1, TS-9, NFR7.2, NFR7.7, NFR21.1): document-intake's architecture checks are ESLint
// rules, so they are tested by running ESLint on small texts as if they were files of the unit. Each
// forbidden import is an error, and the one place that may make it is not.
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
  messages.filter((m) => m.rule === "no-restricted-imports");

jest.setTimeout(240_000);

const use = (line: string) => `${line}\nexport const b = a;\n`;

describe("document-intake import boundaries (plan Step 1; TS-9)", () => {
  const cases: [string, string, string, boolean][] = [
    [
      "imports test-set-quality",
      "units/document-intake/uploads/x.ts",
      use('import { a } from "@/units/test-set-quality/render/pool";'),
      true,
    ],
    [
      "imports bill-analysis",
      "units/document-intake/model/x.ts",
      use('import { a } from "@/units/bill-analysis";'),
      true,
    ],
    [
      "imports the app",
      "units/document-intake/model/x.ts",
      use('import { a } from "@/app/page";'),
      true,
    ],
    [
      "imports contracts",
      "units/document-intake/model/x.ts",
      use('import { a } from "@/contracts/server/errors/result";'),
      false,
    ],
    [
      "imports its own unit",
      "units/document-intake/model/x.ts",
      use('import { a } from "@/units/document-intake/config";'),
      false,
    ],
    [
      "imports pg outside store/pg",
      "units/document-intake/store/x.ts",
      use('import { Pool as a } from "pg";'),
      true,
    ],
    [
      "imports pg in store/pg",
      "units/document-intake/store/pg/x.ts",
      use('import { Pool as a } from "pg";'),
      false,
    ],
    [
      "imports the S3 client outside files/s3",
      "units/document-intake/files/x.ts",
      use('import { S3Client as a } from "@aws-sdk/client-s3";'),
      true,
    ],
    [
      "imports the S3 client in files/s3",
      "units/document-intake/files/s3/x.ts",
      use('import { S3Client as a } from "@aws-sdk/client-s3";'),
      false,
    ],
    [
      "opens a process outside the transports",
      "units/document-intake/render/intakeClient.ts",
      use('import { spawn as a } from "node:child_process";'),
      true,
    ],
    [
      "opens a process in the transports",
      "units/document-intake/render/transports/x.ts",
      use('import { spawn as a } from "node:child_process";'),
      false,
    ],
    [
      "opens a socket outside the transports",
      "units/document-intake/uploads/x.ts",
      use('import { createConnection as a } from "node:net";'),
      true,
    ],
    [
      "reaches a transport outside the client",
      "units/document-intake/uploads/x.ts",
      use('import { a } from "@/units/document-intake/render/transports/childProcess";'),
      true,
    ],
    [
      "reaches a transport from the client",
      "units/document-intake/render/intakeClient.ts",
      use('import { a } from "@/units/document-intake/render/transports/childProcess";'),
      false,
    ],
    [
      "reaches a transport from index.ts",
      "units/document-intake/index.ts",
      use('import { a } from "@/units/document-intake/render/transports/socket";'),
      false,
    ],
    [
      "builds the web database client outside its folder",
      "units/document-intake/uploads/x.ts",
      use('import { a } from "@/units/document-intake/store/pg/webClient";'),
      true,
    ],
    [
      "builds the worker byte-store client outside its folder",
      "units/document-intake/jobs/x.ts",
      use('import { a } from "@/units/document-intake/files/s3/workerClient";'),
      true,
    ],
    [
      "composes a client in index.ts",
      "units/document-intake/index.ts",
      use('import { a } from "@/units/document-intake/store/pg/webClient";'),
      false,
    ],
    [
      "uses a usage-reporting package",
      "units/document-intake/model/x.ts",
      use('import a from "posthog-node";'),
      true,
    ],
    ["imports pino", "units/document-intake/telemetry/x.ts", use('import a from "pino";'), true],
    [
      "imports secure random",
      "units/document-intake/model/x.ts",
      use('import { randomBytes as a } from "node:crypto";'),
      true,
    ],
  ];

  it.each(cases)("%s (%s)", async (_name, file, text, forbidden) => {
    const messages = restricted(await lint(file, text));
    if (forbidden) expect(messages.length).toBeGreaterThan(0);
    else expect(messages).toEqual([]);
  });
});
