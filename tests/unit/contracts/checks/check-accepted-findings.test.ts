// Tests for scripts/check-accepted-findings.mjs (team practice: accepted security
// findings carry a written reason and expire within 90 days).
import { writeFile } from "node:fs/promises";
import path from "node:path";

import {
  loadAcceptedFindings,
  main,
  parseCalendarDate,
  todayUtc,
  validateAcceptedFindings,
} from "@/scripts/lib/accepted-findings.mjs";

import { captureOutput, makeTempDir, runScript, writeJson } from "./helpers";

const TODAY = "2026-11-14";

function entry(overrides: Record<string, unknown> = {}) {
  return {
    id: "js/example-rule:app/example.ts",
    reason: "Synthetic test entry: input is a fixed constant, not user data.",
    acceptedOn: "2026-11-01",
    expiresOn: "2027-01-15",
    ...overrides,
  };
}

describe("validateAcceptedFindings", () => {
  it("passes an empty list", () => {
    const result = validateAcceptedFindings({ findings: [] }, TODAY);
    expect(result.problems).toEqual([]);
    expect(result.accepted.size).toBe(0);
  });

  it("accepts a reasoned entry that expires within 90 days", () => {
    const result = validateAcceptedFindings({ findings: [entry()] }, TODAY);
    expect(result.problems).toEqual([]);
    expect([...result.accepted]).toEqual(["js/example-rule:app/example.ts"]);
  });

  it.each([
    ["missing", { reason: undefined }],
    ["blank", { reason: "   " }],
  ])("fails an entry whose reason is %s", (_label, overrides) => {
    const result = validateAcceptedFindings({ findings: [entry(overrides)] }, TODAY);
    expect(result.problems.join("\n")).toContain("missing written reason");
    expect(result.accepted.size).toBe(0);
  });

  it("accepts an expiry exactly 90 days after acceptance and fails one at 91", () => {
    const at90 = validateAcceptedFindings(
      { findings: [entry({ acceptedOn: "2026-11-01", expiresOn: "2027-01-30" })] },
      TODAY,
    );
    expect(at90.problems).toEqual([]);
    const at91 = validateAcceptedFindings(
      { findings: [entry({ acceptedOn: "2026-11-01", expiresOn: "2027-01-31" })] },
      TODAY,
    );
    expect(at91.problems.join("\n")).toContain("more than 90 days");
  });

  it("fails an expired entry and does not accept it", () => {
    const result = validateAcceptedFindings(
      { findings: [entry({ acceptedOn: "2026-08-01", expiresOn: "2026-11-13" })] },
      TODAY,
    );
    expect(result.problems.join("\n")).toContain("expired on 2026-11-13");
    expect(result.accepted.size).toBe(0);
  });

  it("still accepts an entry on its expiry day", () => {
    const result = validateAcceptedFindings(
      { findings: [entry({ acceptedOn: "2026-09-01", expiresOn: TODAY })] },
      TODAY,
    );
    expect(result.problems).toEqual([]);
  });

  it("fails a missing id, bad dates, expiry before acceptance and a future acceptance", () => {
    const problems = validateAcceptedFindings(
      {
        findings: [
          entry({ id: "" }),
          entry({ id: "a", acceptedOn: "2026-02-30" }),
          entry({ id: "b", expiresOn: "15/01/2027" }),
          entry({ id: "c", acceptedOn: "2026-11-10", expiresOn: "2026-11-10" }),
          entry({ id: "d", acceptedOn: "2026-12-01", expiresOn: "2027-01-01" }),
        ],
      },
      TODAY,
    ).problems.join("\n");
    expect(problems).toContain("#1: missing id");
    expect(problems).toContain("a: acceptedOn is not a YYYY-MM-DD date");
    expect(problems).toContain("b: expiresOn is not a YYYY-MM-DD date");
    expect(problems).toContain("c: expiresOn is not after acceptedOn");
    expect(problems).toContain("d: acceptedOn is in the future");
  });

  it("fails duplicate ids, unknown fields and a wrong document shape", () => {
    expect(
      validateAcceptedFindings({ findings: [entry(), entry()] }, TODAY).problems.join("\n"),
    ).toContain("duplicate id");
    expect(
      validateAcceptedFindings({ findings: [entry({ owner: "x" })] }, TODAY).problems.join("\n"),
    ).toContain('unknown field "owner"');
    expect(validateAcceptedFindings({ findings: [], extra: 1 }, TODAY).problems).toEqual([
      'unknown top-level field "extra"',
    ]);
    expect(validateAcceptedFindings({}, TODAY).problems).toContain('"findings" must be a list');
    expect(validateAcceptedFindings([], TODAY).problems).toEqual([
      "the file must hold a JSON object",
    ]);
    expect(validateAcceptedFindings({ findings: [null] }, TODAY).problems).toEqual([
      "#1: entry is not an object",
    ]);
  });

  it("accepts only the valid entry's own id when another entry is invalid", () => {
    const result = validateAcceptedFindings(
      { findings: [entry({ id: "good" }), entry({ id: "bad", reason: "" })] },
      TODAY,
    );
    expect([...result.accepted]).toEqual(["good"]);
  });

  it("refuses a malformed today value", () => {
    expect(() => validateAcceptedFindings({ findings: [] }, "today")).toThrow(TypeError);
  });
});

describe("date helpers", () => {
  it("parses real dates only", () => {
    expect(parseCalendarDate("2026-11-14")).not.toBeNull();
    expect(parseCalendarDate("2026-13-01")).toBeNull();
    expect(parseCalendarDate(20261114)).toBeNull();
  });

  it("formats today in UTC", () => {
    expect(todayUtc(new Date("2026-11-14T23:30:00-05:00"))).toBe("2026-11-15");
  });
});

describe("check-accepted-findings main", () => {
  let tmp: Awaited<ReturnType<typeof makeTempDir>>;
  beforeEach(async () => {
    tmp = await makeTempDir();
  });
  afterEach(() => tmp.cleanup());

  it("exits 0 for a valid file and 1 for an invalid one", async () => {
    const good = await writeJson(tmp.dir, "good.json", { findings: [entry()] });
    const bad = await writeJson(tmp.dir, "bad.json", { findings: [entry({ reason: "" })] });
    const capture = captureOutput();
    expect(await main([good], capture.out, TODAY)).toBe(0);
    expect(await main([bad], capture.out, TODAY)).toBe(1);
    expect(capture.errors().join("\n")).toContain("missing written reason");
  });

  it("treats a missing file as empty and invalid JSON as a failure", async () => {
    const capture = captureOutput();
    expect(await main([path.join(tmp.dir, "none.json")], capture.out, TODAY)).toBe(0);
    const broken = path.join(tmp.dir, "broken.json");
    await writeFile(broken, "{ not json", "utf8");
    expect(await main([broken], capture.out, TODAY)).toBe(1);
    expect((await loadAcceptedFindings(broken, TODAY)).problems[0]).toContain("not valid JSON");
  });

  it("exits 2 when the path cannot be read", async () => {
    const capture = captureOutput();
    expect(await main([tmp.dir], capture.out, TODAY)).toBe(2);
  });

  it("passes on the repository's own file through the real command line", async () => {
    const result = await runScript("check-accepted-findings.mjs", []);
    expect(result.code).toBe(0);
  });
});
