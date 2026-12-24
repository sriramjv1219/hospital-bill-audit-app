// case-processing code-generation Step 31: the scenario index (NFR20.1; functional-spec.md
// section 9). It names S1 to S32 and fails when a scenario has no test tagged with it. A test is
// tagged by `[S<n>]` anywhere in its name, or by a name that starts `S<n>` followed by `,` or `:`
// (the Group 1 store and model suites). The scan reads the unit's test sources only.
//
// Scenarios built by a later group of the plan are listed in PENDING with the step that adds
// their tests; each shows as a todo here until then, and the index fails once one of them has a
// test but is still listed, so the list cannot go stale.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const SCENARIOS = Array.from({ length: 32 }, (_, i) => `S${i + 1}`);

/** Scenarios whose tests come with the worker process (code-generation Group 3, Step 39). */
const PENDING: Readonly<Record<string, string>> = {
  S12: "Step 39 (lease checker: a killed worker's job resumes from bill-model)",
  S13: "Step 39 (lease checker: a second interruption fails the job INTERRUPTED)",
  S21: "Step 39 (scheduler: one-minute jobs beside a 10-minute hourly job)",
  S23: "Step 39 (lease checker: a held follow-up behind a twice-interrupted job)",
};

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return testFiles(full);
    return /\.(test|spec)\.ts$|Suite\.ts$/.test(entry.name) ? [full] : [];
  });
}

/** Every test name (the first string argument of `it` or `test`) in the unit's test sources. */
function testNames(): string[] {
  const names: string[] = [];
  const call = /\b(?:it|test)(?:\.each\([^)]*\))?\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g;
  for (const file of testFiles(ROOT)) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(call)) names.push(match[2]!);
  }
  return names;
}

/** The scenarios a test name is tagged with. */
function tagsOf(name: string): string[] {
  const bracketed = [...name.matchAll(/\[(S\d+)\]/g)].map((m) => m[1]!);
  const leading = /^(S\d+)[,:]/.exec(name);
  return [...bracketed, ...(leading ? [leading[1]!] : [])];
}

const tagged = new Map<string, number>();
for (const name of testNames()) {
  for (const tag of tagsOf(name)) tagged.set(tag, (tagged.get(tag) ?? 0) + 1);
}

describe("the scenario index (NFR20.1)", () => {
  it("reads both tag styles", () => {
    expect(tagsOf("runs a 3-page PDF [S1]")).toEqual(["S1"]);
    expect(tagsOf("S4, BR2.4: claims the oldest job")).toEqual(["S4"]);
    expect(tagsOf("S24: ends a job")).toEqual(["S24"]);
    expect(tagsOf("an S9-like case without a tag")).toEqual([]);
  });

  it("names only S1 to S32", () => {
    const unknown = [...tagged.keys()].filter((tag) => !SCENARIOS.includes(tag));
    expect(unknown).toEqual([]);
  });

  for (const scenario of SCENARIOS) {
    if (PENDING[scenario]) {
      it(`${scenario} has no test yet and is still listed as pending`, () => {
        expect(tagged.get(scenario) ?? 0).toBe(0);
      });
      it.todo(`${scenario}: ${PENDING[scenario]}`);
      continue;
    }
    it(`${scenario} has at least one tagged test`, () => {
      expect(tagged.get(scenario) ?? 0).toBeGreaterThan(0);
    });
  }
});
