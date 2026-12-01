// Tests for scripts/check-codeql-sarif.mjs: high and critical CodeQL findings
// (security severity 7.0 and above) block; medium ones are listed only; an accepted,
// unexpired finding passes (team practice; code-generation Q1 and Q1a).
// Every results file here is synthetic.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  evaluateFindings,
  extractFindings,
  main,
  severityBand,
} from "@/scripts/lib/codeql-sarif.mjs";

import { captureOutput, makeTempDir, runScript, writeJson } from "./helpers";

const TODAY = "2026-11-14";

type SyntheticResult = {
  ruleId: string;
  file: string;
  line?: number;
  baselineState?: string;
  severity?: string;
};

/** Builds a synthetic SARIF 2.1.0 document shaped like CodeQL's output. */
function sarif(rules: Record<string, string | undefined>, results: SyntheticResult[]) {
  return {
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: { name: "CodeQL", rules: [] },
          extensions: [
            {
              name: "codeql/javascript-queries",
              rules: Object.entries(rules).map(([id, severity]) => ({
                id,
                properties: severity === undefined ? {} : { "security-severity": severity },
              })),
            },
          ],
        },
        results: results.map((r) => ({
          ruleId: r.ruleId,
          ...(r.baselineState ? { baselineState: r.baselineState } : {}),
          ...(r.severity ? { properties: { "security-severity": r.severity } } : {}),
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: r.file },
                region: { startLine: r.line ?? 1 },
              },
            },
          ],
        })),
      },
    ],
  };
}

const RULES = {
  "js/high-rule": "7.0",
  "js/critical-rule": "9.5",
  "js/medium-rule": "5.0",
  "js/quality-rule": undefined,
};

describe("severityBand", () => {
  it.each([
    [9.5, "critical"],
    [9.0, "critical"],
    [7.0, "high"],
    [6.9, "medium"],
    [4.0, "medium"],
    [3.9, "low"],
    [null, "none"],
  ])("puts %s in the %s band", (score, band) => {
    expect(severityBand(score)).toBe(band);
  });
});

describe("extractFindings and evaluateFindings", () => {
  it("passes a results file with no findings", () => {
    const findings = extractFindings([sarif(RULES, [])]);
    expect(evaluateFindings(findings, new Set()).blocking).toEqual([]);
  });

  it("blocks a 7.0 finding and a 9.5 finding", () => {
    const findings = extractFindings([
      sarif(RULES, [
        { ruleId: "js/high-rule", file: "app/a.ts" },
        { ruleId: "js/critical-rule", file: "app/b.ts" },
      ]),
    ]);
    const { blocking } = evaluateFindings(findings, new Set());
    expect(blocking.map((f) => [f.id, f.band])).toEqual([
      ["js/high-rule:app/a.ts", "high"],
      ["js/critical-rule:app/b.ts", "critical"],
    ]);
  });

  it("lists a 5.0 finding and a finding with no security severity without blocking", () => {
    const findings = extractFindings([
      sarif(RULES, [
        { ruleId: "js/medium-rule", file: "app/c.ts" },
        { ruleId: "js/quality-rule", file: "app/d.ts" },
      ]),
    ]);
    const { blocking, listed } = evaluateFindings(findings, new Set());
    expect(blocking).toEqual([]);
    expect(listed.map((f) => f.band)).toEqual(["medium", "none"]);
  });

  it("lets an accepted finding through for its own ID only", () => {
    const findings = extractFindings([
      sarif(RULES, [
        { ruleId: "js/high-rule", file: "app/a.ts" },
        { ruleId: "js/high-rule", file: "app/other.ts" },
        { ruleId: "js/critical-rule", file: "app/a.ts" },
      ]),
    ]);
    const { blocking, accepted } = evaluateFindings(findings, new Set(["js/high-rule:app/a.ts"]));
    expect(accepted.map((f) => f.id)).toEqual(["js/high-rule:app/a.ts"]);
    expect(blocking.map((f) => f.id)).toEqual([
      "js/high-rule:app/other.ts",
      "js/critical-rule:app/a.ts",
    ]);
  });

  it("uses a severity on the result itself and skips results already fixed", () => {
    const findings = extractFindings([
      sarif({}, [
        { ruleId: "js/unlisted", file: "app/e.ts", severity: "8.1" },
        { ruleId: "js/critical-rule", file: "app/f.ts", baselineState: "absent" },
      ]),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ id: "js/unlisted:app/e.ts", severity: 8.1, band: "high" });
  });

  it("refuses a document that is not SARIF", () => {
    expect(() => extractFindings([{ version: "2.1.0" }])).toThrow(TypeError);
  });
});

describe("check-codeql-sarif main", () => {
  let tmp: Awaited<ReturnType<typeof makeTempDir>>;
  let acceptedFile: string;
  beforeEach(async () => {
    tmp = await makeTempDir();
    acceptedFile = await writeJson(tmp.dir, "accepted.json", { findings: [] });
  });
  afterEach(() => tmp.cleanup());

  it("exits 0 with no findings", async () => {
    const file = await writeJson(tmp.dir, "r.sarif", sarif(RULES, []));
    expect(await main([file, acceptedFile], captureOutput().out, TODAY)).toBe(0);
  });

  it("exits 1 on a 7.0 finding and names it", async () => {
    const file = await writeJson(
      tmp.dir,
      "r.sarif",
      sarif(RULES, [{ ruleId: "js/high-rule", file: "app/a.ts", line: 12 }]),
    );
    const capture = captureOutput();
    expect(await main([file, acceptedFile], capture.out, TODAY)).toBe(1);
    expect(capture.errors().join("\n")).toContain("BLOCKING: high (7) js/high-rule at app/a.ts:12");
  });

  it("posts a blocking finding as a GitHub annotation only inside GitHub Actions", async () => {
    const file = await writeJson(
      tmp.dir,
      "r.sarif",
      sarif(RULES, [{ ruleId: "js/high-rule", file: "app/a.ts", line: 12 }]),
    );
    const inActions = captureOutput();
    expect(await main([file, acceptedFile], inActions.out, TODAY, { GITHUB_ACTIONS: "true" })).toBe(
      1,
    );
    const annotations = inActions.logs().filter((l) => l.startsWith("::error "));
    expect(annotations).toHaveLength(1);
    expect(annotations[0]).toMatch(/^::error file=app\/a\.ts,line=12,title=CodeQL high::/);
    const local = captureOutput();
    expect(await main([file, acceptedFile], local.out, TODAY, {})).toBe(1);
    expect(local.all()).not.toContain("::error");
  });

  it("exits 0 on a 5.0 finding and lists it", async () => {
    const file = await writeJson(
      tmp.dir,
      "r.sarif",
      sarif(RULES, [{ ruleId: "js/medium-rule", file: "app/c.ts" }]),
    );
    const capture = captureOutput();
    expect(await main([file, acceptedFile], capture.out, TODAY)).toBe(0);
    expect(capture.logs().join("\n")).toContain("listed (not blocking): medium (5)");
  });

  it("exits 0 when the 9.5 finding is accepted and unexpired", async () => {
    const file = await writeJson(
      tmp.dir,
      "r.sarif",
      sarif(RULES, [{ ruleId: "js/critical-rule", file: "app/b.ts" }]),
    );
    const accepted = await writeJson(tmp.dir, "ok.json", {
      findings: [
        {
          id: "js/critical-rule:app/b.ts",
          reason: "Synthetic test entry: the flagged value is a build-time constant.",
          acceptedOn: "2026-11-01",
          expiresOn: "2027-01-01",
        },
      ],
    });
    const capture = captureOutput();
    expect(await main([file, accepted], capture.out, TODAY)).toBe(0);
    expect(capture.logs().join("\n")).toContain("accepted until expiry");
  });

  it("exits 1 when the acceptance has expired", async () => {
    const file = await writeJson(
      tmp.dir,
      "r.sarif",
      sarif(RULES, [{ ruleId: "js/critical-rule", file: "app/b.ts" }]),
    );
    const expired = await writeJson(tmp.dir, "expired.json", {
      findings: [
        {
          id: "js/critical-rule:app/b.ts",
          reason: "Synthetic test entry.",
          acceptedOn: "2026-08-01",
          expiresOn: "2026-10-01",
        },
      ],
    });
    const capture = captureOutput();
    expect(await main([file, expired], capture.out, TODAY)).toBe(1);
    expect(capture.errors().join("\n")).toContain("ignored accepted-findings entry");
  });

  it("reads every .sarif file in a folder", async () => {
    const folder = path.join(tmp.dir, "results");
    await mkdir(folder);
    await writeJson(folder, "a.sarif", sarif(RULES, []));
    await writeJson(
      folder,
      "b.sarif",
      sarif(RULES, [{ ruleId: "js/critical-rule", file: "app/b.ts" }]),
    );
    await writeFile(path.join(folder, "notes.txt"), "ignored", "utf8");
    expect(await main([folder, acceptedFile], captureOutput().out, TODAY)).toBe(1);
  });

  it("exits 2 with no argument, an empty folder or unreadable results", async () => {
    expect(await main([], captureOutput().out, TODAY)).toBe(2);
    const empty = path.join(tmp.dir, "empty");
    await mkdir(empty);
    expect(await main([empty, acceptedFile], captureOutput().out, TODAY)).toBe(2);
    const broken = path.join(tmp.dir, "broken.sarif");
    await writeFile(broken, "{", "utf8");
    expect(await main([broken, acceptedFile], captureOutput().out, TODAY)).toBe(2);
  });

  it("fails through the real command line on a blocking finding", async () => {
    const file = await writeJson(
      tmp.dir,
      "r.sarif",
      sarif(RULES, [{ ruleId: "js/high-rule", file: "app/a.ts" }]),
    );
    const result = await runScript("check-codeql-sarif.mjs", [file, acceptedFile]);
    expect(result.code).toBe(1);
  });
});
