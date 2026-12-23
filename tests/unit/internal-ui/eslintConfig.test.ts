// internal-ui security-design section 15 and 16 (reviews R-09, R-15): the lint rules and the import
// boundary are tested by running ESLint on fixture texts as if they were files of the unit. Each
// refused import, storage global, console call and raw-HTML prop is an error; the allowed file and
// the two named exceptions are not. Fixtures are `.txt` so no other tool reads them as code.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { findUseCache, main as useCacheMain } from "@/scripts/lib/no-use-cache.mjs";

interface LintMessage {
  rule: string | null;
  severity: number;
  message: string;
}

const FIXTURES = path.join(process.cwd(), "tests/fixtures/lint/internal-ui");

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
          report[0].messages.map((m) => ({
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

const BOUNDARY_RULES = new Set([
  "no-restricted-imports",
  "no-restricted-globals",
  "no-restricted-properties",
  "no-console",
  "react/no-danger",
]);
const boundaryErrors = (messages: LintMessage[]) =>
  messages.filter((m) => m.severity === 2 && m.rule !== null && BOUNDARY_RULES.has(m.rule));

jest.setTimeout(180_000);

const UNIT_FILE = "units/internal-ui/parts/Fixture.tsx";
const PAGE_FILE = "app/internal/(tools)/fixture/page.tsx";

describe("internal-ui refused imports and globals (security-design section 15)", () => {
  const refused: [string, string, string, string][] = [
    [
      "the contracts container outside access/",
      "import-container.ts.txt",
      UNIT_FILE,
      "no-restricted-imports",
    ],
    ["server contracts", "import-contracts-server.ts.txt", UNIT_FILE, "no-restricted-imports"],
    ["another unit", "import-other-unit.ts.txt", UNIT_FILE, "no-restricted-imports"],
    ["the app", "import-app.ts.txt", PAGE_FILE, "no-restricted-imports"],
    ["pg", "import-pg.ts.txt", UNIT_FILE, "no-restricted-imports"],
    ["pino", "import-pino.ts.txt", PAGE_FILE, "no-restricted-imports"],
    ["crypto random", "import-crypto-random.ts.txt", UNIT_FILE, "no-restricted-imports"],
    ["a script", "import-scripts.ts.txt", UNIT_FILE, "no-restricted-imports"],
    ["localStorage", "global-local-storage.ts.txt", UNIT_FILE, "no-restricted-globals"],
    [
      "sessionStorage outside stepUpStore",
      "global-session-storage.ts.txt",
      PAGE_FILE,
      "no-restricted-globals",
    ],
    ["indexedDB", "global-indexed-db.ts.txt", UNIT_FILE, "no-restricted-globals"],
    ["caches", "global-caches.ts.txt", UNIT_FILE, "no-restricted-globals"],
    [
      "window.sessionStorage",
      "property-window-session-storage.ts.txt",
      UNIT_FILE,
      "no-restricted-properties",
    ],
    [
      "globalThis.localStorage",
      "property-globalthis-local-storage.ts.txt",
      PAGE_FILE,
      "no-restricted-properties",
    ],
    ["a console call", "console-call.ts.txt", PAGE_FILE, "no-console"],
    ["dangerouslySetInnerHTML in the unit", "danger.tsx.txt", UNIT_FILE, "react/no-danger"],
    ["dangerouslySetInnerHTML in a page", "danger.tsx.txt", PAGE_FILE, "react/no-danger"],
    [
      "dangerouslySetInnerHTML in components/ui",
      "danger.tsx.txt",
      "components/ui/fixture.tsx",
      "react/no-danger",
    ],
  ];

  it.each(refused)("refuses %s", async (_name, fixture, file, rule) => {
    const errors = boundaryErrors(await lint(file, fixture));
    expect(errors.map((e) => e.rule)).toContain(rule);
  });

  it("allows the browser-safe imports the boundary names", async () => {
    expect(boundaryErrors(await lint(UNIT_FILE, "allowed.tsx.txt"))).toEqual([]);
    expect(boundaryErrors(await lint(PAGE_FILE, "allowed.tsx.txt"))).toEqual([]);
  });

  it("allows session storage in stepUpStore only", async () => {
    expect(
      boundaryErrors(await lint("units/internal-ui/stepup/stepUpStore.ts", "step-up-store.ts.txt")),
    ).toEqual([]);
    const elsewhere = boundaryErrors(await lint(UNIT_FILE, "step-up-store.ts.txt"));
    expect(elsewhere.length).toBeGreaterThan(0);
    const otherStorage = boundaryErrors(
      await lint("units/internal-ui/stepup/stepUpStore.ts", "global-local-storage.ts.txt"),
    );
    expect(otherStorage.map((e) => e.rule)).toContain("no-restricted-globals");
  });

  it("allows the contracts container in access/ only", async () => {
    expect(
      boundaryErrors(
        await lint("units/internal-ui/access/guardPage.ts", "container-from-access.ts.txt"),
      ),
    ).toEqual([]);
    const other = boundaryErrors(
      await lint("units/internal-ui/access/guardPage.ts", "import-other-unit.ts.txt"),
    );
    expect(other.map((e) => e.rule)).toContain("no-restricted-imports");
  });

  it("leaves the internal API routes to their own rules", async () => {
    const errors = boundaryErrors(
      await lint("app/internal/api/fixture/route.ts", "import-container.ts.txt"),
    );
    expect(errors).toEqual([]);
  });
});

describe("contracts/shared import boundary (CN-IU6; R-15)", () => {
  const SHARED_FILE = "contracts/shared/library/fixture.ts";
  it.each([
    ["server-only", "shared-server-only.ts.txt"],
    ["server contracts", "shared-contracts-server.ts.txt"],
    ["a unit", "shared-unit.ts.txt"],
    ["the app", "shared-app.ts.txt"],
    ["pino", "import-pino.ts.txt"],
  ])("refuses %s", async (_name, fixture) => {
    const errors = boundaryErrors(await lint(SHARED_FILE, fixture));
    expect(errors.map((e) => e.rule)).toContain("no-restricted-imports");
  });
});

describe('the "use cache" search (NFR8.1)', () => {
  it("finds no directive in the unit, its pages or components/ui", async () => {
    expect(await findUseCache(process.cwd())).toEqual([]);
  });

  it("finds a directive in a fixture tree and fails", async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
    const os = await import("node:os");
    const root = await mkdtemp(path.join(os.tmpdir(), "use-cache-"));
    try {
      await mkdir(path.join(root, "app/internal/x"), { recursive: true });
      await writeFile(path.join(root, "app/internal/x/page.tsx"), '"use cache: private";\n');
      await mkdir(path.join(root, "units/internal-ui"), { recursive: true });
      await writeFile(path.join(root, "units/internal-ui/a.ts"), "export const a = 'use cache';\n");
      expect(await findUseCache(root)).toEqual([
        "app/internal/x/page.tsx:1",
        "units/internal-ui/a.ts:1",
      ]);
      const log = { error: jest.fn(), log: jest.fn() };
      expect(await useCacheMain([root], { root: "/unused", log })).toBe(1);
      expect(log.error).toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("passes on an empty tree", async () => {
    const log = { error: jest.fn(), log: jest.fn() };
    const os = await import("node:os");
    expect(await useCacheMain([], { root: os.tmpdir() + "/no-such-tree-" + Date.now(), log })).toBe(
      0,
    );
    expect(log.log).toHaveBeenCalled();
  });
});
