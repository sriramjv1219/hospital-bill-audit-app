// Step 11: the Trivy image-scan check (Infrastructure Design R-09) and the check-logic digest
// (Infrastructure Design section 1.1).
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  classify,
  main as trivyMain,
  trivyFindingId,
  vulnerabilitiesOf,
} from "@/scripts/lib/trivy-results.mjs";
import { digestOf, logicFiles, main as digestMain } from "@/scripts/lib/logic-digest.mjs";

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

  it("prints the digest, and the list with --list", async () => {
    const o = out();
    expect(await digestMain(["--list"], o, process.cwd())).toBe(0);
    expect(o.lines.at(-1)).toMatch(/^log [0-9a-f]{64}$/);
    expect(o.lines.some((l) => l.includes("units/bill-analysis/model/settings.ts"))).toBe(true);
  });
});
