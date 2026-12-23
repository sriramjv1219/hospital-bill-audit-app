// Step 11: the Trivy image-scan check (Infrastructure Design R-09) and the check-logic digest
// (Infrastructure Design section 1.1).
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  classify,
  main as trivyMain,
  trivyFindingId,
  vulnerabilitiesOf,
} from "@/scripts/lib/trivy-results.mjs";
import {
  digestOf,
  LOGIC_PATHS,
  logicFiles,
  main as digestMain,
} from "@/scripts/lib/logic-digest.mjs";

const TODAY = "2026-11-30";
const report = (...vulns: { VulnerabilityID: string; PkgName: string; Severity: string }[]) => ({
  Results: [
    { Target: "hbc-reader:ci (debian 12)", Vulnerabilities: vulns },
    { Target: "node_modules" },
  ],
});
const out = () => {
  const lines: string[] = [];
  const sink = {
    lines,
    log: (m: string) => void lines.push(`log ${m}`),
    error: (m: string) => void lines.push(`error ${m}`),
  };
  return sink as typeof sink & Console;
};

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "hbc-scripts-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

async function write(name: string, value: unknown) {
  const file = path.join(dir, name);
  await writeFile(file, JSON.stringify(value));
  return file;
}

describe("Trivy image-scan check", () => {
  const high = { VulnerabilityID: "CVE-2026-0001", PkgName: "libexample", Severity: "HIGH" };
  const medium = { VulnerabilityID: "CVE-2026-0002", PkgName: "libother", Severity: "MEDIUM" };

  it("names a finding trivy:<vulnerability ID>:<package>", () => {
    expect(trivyFindingId(high)).toBe("trivy:CVE-2026-0001:libexample");
  });

  it("blocks an unaccepted high finding and only lists a medium one", async () => {
    const o = out();
    const code = await trivyMain(
      [await write("r.json", report(high, medium)), await write("a.json", { findings: [] })],
      o,
      TODAY,
    );
    expect(code).toBe(1);
    expect(o.lines).toContain("error check-trivy: blocking HIGH trivy:CVE-2026-0001:libexample");
    expect(o.lines).toContain("log check-trivy: reported MEDIUM trivy:CVE-2026-0002:libother");
  });

  it("posts blocking findings as GitHub annotations only inside GitHub Actions", async () => {
    const files = [
      await write("r.json", report(high, medium)),
      await write("a.json", { findings: [] }),
    ];
    const inActions = out();
    expect(await trivyMain(files, inActions, TODAY, { GITHUB_ACTIONS: "true" })).toBe(1);
    const annotations = inActions.lines.filter((l) => l.startsWith("log ::error "));
    expect(annotations).toHaveLength(1);
    expect(annotations[0]).toContain("title=Trivy HIGH::trivy:CVE-2026-0001:libexample in ");
    const local = out();
    expect(await trivyMain(files, local, TODAY, {})).toBe(1);
    expect(local.lines.some((l) => l.includes("::error"))).toBe(false);
  });

  it("passes a high finding accepted with a reason and an unexpired expiry", async () => {
    const accepted = {
      findings: [
        {
          id: "trivy:CVE-2026-0001:libexample",
          reason: "not reachable from the reader",
          acceptedOn: "2026-11-20",
          expiresOn: "2027-01-20",
        },
      ],
    };
    const code = await trivyMain(
      [await write("r.json", report(high)), await write("a.json", accepted)],
      out(),
      TODAY,
    );
    expect(code).toBe(0);
  });

  it("does not let an acceptance for another package hide the finding, nor an expired one", async () => {
    const other = {
      findings: [
        {
          id: "trivy:CVE-2026-0001:libelse",
          reason: "r",
          acceptedOn: "2026-11-20",
          expiresOn: "2027-01-20",
        },
      ],
    };
    expect(
      await trivyMain(
        [await write("r.json", report(high)), await write("a.json", other)],
        out(),
        TODAY,
      ),
    ).toBe(1);
    const expired = {
      findings: [
        {
          id: "trivy:CVE-2026-0001:libexample",
          reason: "r",
          acceptedOn: "2026-08-01",
          expiresOn: "2026-10-01",
        },
      ],
    };
    expect(
      await trivyMain(
        [await write("r.json", report(high)), await write("a.json", expired)],
        out(),
        TODAY,
      ),
    ).toBe(1);
  });

  it("refuses a missing argument and a file that is not a Trivy report", async () => {
    expect(await trivyMain([], out(), TODAY)).toBe(2);
    expect(await trivyMain([await write("bad.json", { nope: true })], out(), TODAY)).toBe(2);
    expect(() => vulnerabilitiesOf(null)).toThrow();
    expect(classify([{ ...high, Severity: "CRITICAL" }], new Set()).blocking).toHaveLength(1);
  });
});

describe("check-logic digest", () => {
  it("is stable, sorted by path, and changes when a covered file changes", async () => {
    await mkdir(path.join(dir, "units/bill-analysis/parse"), { recursive: true });
    await mkdir(path.join(dir, "units/bill-analysis/model"), { recursive: true });
    await writeFile(path.join(dir, "units/bill-analysis/parse/b.ts"), "export const b = 1;\n");
    await writeFile(path.join(dir, "units/bill-analysis/parse/a.ts"), "export const a = 1;\n");
    await writeFile(
      path.join(dir, "units/bill-analysis/model/settings.ts"),
      "export const s = 1;\n",
    );
    await writeFile(path.join(dir, "units/bill-analysis/parse/notes.txt"), "ignored\n");
    const files = await logicFiles(dir);
    expect(files.map((f) => f.path)).toEqual([
      "units/bill-analysis/model/settings.ts",
      "units/bill-analysis/parse/a.ts",
      "units/bill-analysis/parse/b.ts",
    ]);
    const before = digestOf(files);
    expect(digestOf(await logicFiles(dir))).toBe(before);
    await writeFile(path.join(dir, "units/bill-analysis/parse/a.ts"), "export const a = 2;\n");
    expect(digestOf(await logicFiles(dir))).not.toBe(before);
  });

  it("covers findings-report's grouping, money, classing, routing and classify-path files only (R-04, review R-02, Step 29)", async () => {
    expect(LOGIC_PATHS).toEqual(
      expect.arrayContaining([
        "units/findings-report/build/grouping",
        "units/findings-report/build/money",
        "units/findings-report/build/classing",
        "units/findings-report/build/routing",
        "units/findings-report/build/screening",
        "units/findings-report/build/lineIndex.ts",
        "units/findings-report/classifier",
        // Founder decision 2: CATEGORIES order breaks ties between categories (BR2.6).
        "contracts/server/vocabulary/vocabulary.ts",
      ]),
    );
    // Founder decision 1: the profiles hold wording only, so they are not a rules change.
    expect(LOGIC_PATHS.some((p) => p.includes("wording"))).toBe(false);
    const listed = (await logicFiles(process.cwd())).map((f) => f.path);
    expect(listed).toContain("contracts/server/vocabulary/vocabulary.ts");
    // internal-ui NFR Design R-12: CATEGORIES moved to the browser-safe shared vocabulary (CN-IU6),
    // which joins the digest; the server file re-exports it and stays listed.
    expect(listed.filter((p) => p.startsWith("contracts/"))).toEqual([
      "contracts/server/vocabulary/vocabulary.ts",
      "contracts/shared/library/vocabulary.ts",
    ]);
    const findingsReport = listed.filter((p) => p.startsWith("units/findings-report/"));
    expect(findingsReport).toEqual(
      expect.arrayContaining([
        "units/findings-report/build/grouping/grouping.ts",
        "units/findings-report/build/money/money.ts",
        "units/findings-report/build/classing/classing.ts",
        "units/findings-report/build/routing/routing.ts",
        "units/findings-report/build/routing/checkTraits.ts",
        "units/findings-report/build/screening/screening.ts",
        "units/findings-report/build/screening/defaultCategories.ts",
        "units/findings-report/build/lineIndex.ts",
        "units/findings-report/classifier/findingClassifier.ts",
      ]),
    );
    // The wording (profiles included), the finding builder itself, tests and fixtures stay out.
    for (const p of findingsReport) {
      expect(p).toMatch(
        /^units\/findings-report\/(build\/(grouping|money|classing|routing|screening)\/|build\/lineIndex\.ts$|classifier\/)/,
      );
    }
    expect(listed.some((p) => p.startsWith("tests/"))).toBe(false);
  });

  it("lists every findings-report file the FindingClassifier runs, apart from named non-scoring ones (review R-02)", async () => {
    // Follows the runtime imports (not `import type`) from the classifier through the unit.
    const NOT_SCORING: Record<string, string> = {
      "units/findings-report/boundary.ts": "the server-only marker; no logic",
      "units/findings-report/format/dateTime.ts": "the line index uses it for location text only",
      "units/findings-report/wording/labels.ts":
        "the line index uses it for location text only; FAMILY_DOCUMENTS is defined in checkTraits",
    };
    const IMPORT =
      /^\s*(?:import|export)\s+(?!type\b)[^;]*?\s*from\s*"@\/(units\/findings-report\/[^"]+)"|^\s*import\s+"@\/(units\/findings-report\/[^"]+)"/gm;
    const root = process.cwd();
    const seen = new Set<string>();
    const queue = ["units/findings-report/classifier/findingClassifier.ts"];
    while (queue.length > 0) {
      const file = queue.shift()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const source = await readFile(path.join(root, file), "utf8");
      for (const m of source.matchAll(IMPORT)) {
        const spec = m[1] ?? m[2];
        for (const candidate of [`${spec}.ts`, `${spec}/index.ts`]) {
          const found = await stat(path.join(root, candidate)).then(
            (s) => s.isFile(),
            () => false,
          );
          if (found) {
            queue.push(candidate);
            break;
          }
        }
      }
    }
    expect(seen.size).toBeGreaterThan(5);
    // Step 29: the classifier reads each check's default category from the rules table, not the
    // wording profiles, so a wording-only edit cannot change what is scored.
    expect([...seen].filter((f) => f.includes("/wording/profiles/"))).toEqual([]);
    expect(seen).toContain("units/findings-report/build/screening/defaultCategories.ts");
    const listed = new Set((await logicFiles(root)).map((f) => f.path));
    const missing = [...seen].filter((f) => !listed.has(f) && !(f in NOT_SCORING)).sort();
    expect(missing).toEqual([]);
  });

  it("prints the digest, and the list with --list", async () => {
    const o = out();
    expect(await digestMain(["--list"], o, process.cwd())).toBe(0);
    expect(o.lines.at(-1)).toMatch(/^log [0-9a-f]{64}$/);
    expect(o.lines.some((l) => l.includes("units/bill-analysis/model/settings.ts"))).toBe(true);
  });
});
