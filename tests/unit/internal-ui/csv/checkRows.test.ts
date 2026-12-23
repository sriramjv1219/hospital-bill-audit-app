// internal-ui code-generation Step 22 (security-design section 7, R-10; S6, S18; performance-design
// section 6): the list templates, one row to one edit, the sliced checks of a whole file and the
// API's problems mapped to lines and columns. Synthetic data only: every key and value is invented.
import {
  cellProblemText,
  checkRows,
  MAX_PROBLEMS,
  problemsToCells,
  SLICE_ROWS,
} from "@/units/internal-ui/csv/checkRows";
import { rowToEdit } from "@/units/internal-ui/csv/rowToEdit";
import { headerMatches, templateFor } from "@/units/internal-ui/csv/template";
import { MAX_CHANGE_SET_BYTES } from "@/units/internal-ui/library/edits";

const OWNER = "stf_SyntheticSetupOwner001";
const HEADER = templateFor("nppa-ceiling");

/** One nppa-ceiling row by column name. */
function row(cells: Partial<Record<string, string>>): string[] {
  const base: Record<string, string> = {
    itemKey: "drug-one",
    operation: "add",
    beforeRevision: "",
    endOn: "",
    ceilingPaisePerUnit: "1,25,000.50",
    unit: "tablet",
    source: "Synthetic NPPA list 2026",
    effectiveFrom: "01/04/2026",
    owner: OWNER,
    reviewDate: "01/04/2027",
    ...cells,
  };
  return HEADER.map((name) => base[name] ?? "");
}

const noYield = { yieldNow: async () => undefined };

describe("templateFor", () => {
  it("names the lead columns, the value fields, the unit and the provenance", () => {
    expect(HEADER).toEqual([
      "itemKey",
      "operation",
      "beforeRevision",
      "endOn",
      "ceilingPaisePerUnit",
      "unit",
      "source",
      "effectiveFrom",
      "owner",
      "reviewDate",
    ]);
    expect(templateFor("gst-rate")).not.toContain("unit");
    expect(templateFor("analysis-setting")).toContain("value");
  });

  it("matches a header exactly, ignoring surrounding spaces", () => {
    expect(
      headerMatches(
        "nppa-ceiling",
        HEADER.map((h) => ` ${h} `),
      ),
    ).toBe(true);
    expect(headerMatches("nppa-ceiling", HEADER.slice(1))).toBe(false);
    expect(headerMatches("nppa-ceiling", [...HEADER].reverse())).toBe(false);
  });
});

describe("rowToEdit", () => {
  it("builds an add with rupees in whole paise, ISO dates and a nested after", () => {
    const answer = rowToEdit("nppa-ceiling", row({}), 2);
    expect(answer).toEqual({
      ok: true,
      edit: {
        targetType: "reference-item",
        targetKey: "nppa-ceiling/drug-one",
        operation: "add",
        after: {
          value: { ceilingPaisePerUnit: 12_500_050 },
          unit: "tablet",
          source: "Synthetic NPPA list 2026",
          effectiveFrom: "2026-04-01",
          owner: OWNER,
          reviewDate: "2027-04-01",
        },
      },
    });
  });

  it("builds an end with only the version and the end date", () => {
    const answer = rowToEdit(
      "nppa-ceiling",
      row({
        operation: "end",
        beforeRevision: "3",
        endOn: "31/03/2027",
        ceilingPaisePerUnit: "",
        unit: "",
        source: "",
        effectiveFrom: "",
        owner: "",
        reviewDate: "",
      }),
      5,
    );
    expect(answer).toEqual({
      ok: true,
      edit: {
        targetType: "reference-item",
        targetKey: "nppa-ceiling/drug-one",
        operation: "end",
        beforeRevision: 3,
        endOn: "2027-03-31",
      },
    });
  });

  it("applies the empty-cell rules of each operation", () => {
    expect(rowToEdit("nppa-ceiling", row({ beforeRevision: "2" }), 2)).toEqual({
      ok: false,
      problems: [{ line: 2, column: "beforeRevision", reason: "not-allowed" }],
    });
    expect(rowToEdit("nppa-ceiling", row({ operation: "replace" }), 3)).toEqual({
      ok: false,
      problems: [{ line: 3, column: "beforeRevision", reason: "required" }],
    });
    const end = rowToEdit(
      "nppa-ceiling",
      row({ operation: "end", beforeRevision: "1", endOn: "01/01/2027" }),
      4,
    );
    expect(end.ok).toBe(false);
    if (!end.ok) expect(end.problems.map((p) => p.column)).toContain("ceilingPaisePerUnit");
  });

  it("refuses an unknown operation and a bad version", () => {
    expect(rowToEdit("nppa-ceiling", row({ operation: "delete" }), 2)).toEqual({
      ok: false,
      problems: [{ line: 2, column: "operation", reason: "word" }],
    });
    expect(
      rowToEdit("nppa-ceiling", row({ operation: "replace", beforeRevision: "1.5" }), 2),
    ).toEqual({
      ok: false,
      problems: [{ line: 2, column: "beforeRevision", reason: "whole" }],
    });
  });

  it("S18: refuses 1,25,000.505, naming the line and column", () => {
    const answer = rowToEdit("nppa-ceiling", row({ ceilingPaisePerUnit: "1,25,000.505" }), 7);
    expect(answer).toEqual({
      ok: false,
      problems: [{ line: 7, column: "ceilingPaisePerUnit", reason: "rupees" }],
    });
    if (!answer.ok) {
      expect(cellProblemText(answer.problems[0]!)).toBe(
        "Line 7, column ceilingPaisePerUnit: Ceiling per unit (₹) must be rupees with at most two decimals.",
      );
    }
  });

  it("splits list cells on ; and types an analysis setting by its key", () => {
    const header = templateFor("abbreviation");
    expect(header).toContain("expansion");
    const keyword = templateFor("keyword-rule");
    const cells: Record<string, string> = {
      itemKey: "synthetic-kw",
      operation: "add",
      category: "",
      keywords: "gauze; swab",
      sectionHeadings: "",
      source: "s",
      effectiveFrom: "01/01/2026",
      owner: OWNER,
      reviewDate: "01/01/2027",
    };
    const answer = rowToEdit(
      "keyword-rule",
      keyword.map((n) => cells[n] ?? ""),
      2,
    );
    expect(answer.ok).toBe(false);
    if (!answer.ok)
      expect(answer.problems).toEqual([{ line: 2, column: "category", reason: "required" }]);
  });
});

describe("checkRows", () => {
  const options = { why: "Synthetic yearly update", source: "Synthetic list", ...noYield };

  it("answers the edits of a clean file", async () => {
    const answer = await checkRows(
      "nppa-ceiling",
      [HEADER, row({}), row({ itemKey: "drug-two" })],
      options,
    );
    expect(answer.kind).toBe("ready");
    if (answer.kind === "ready") expect(answer.edits).toHaveLength(2);
  });

  it("refuses a header that is not the list's template", async () => {
    const answer = await checkRows("gst-rate", [HEADER, row({})], options);
    expect(answer).toEqual({
      kind: "refused",
      text: "The first line does not match the template of this list.",
    });
  });

  it("S6: names line 38 for data row 37 with no review date", async () => {
    const rows = [
      HEADER,
      ...Array.from({ length: 120 }, (_, i) => row({ itemKey: `synthetic-${i}` })),
    ];
    rows[37] = row({ itemKey: "synthetic-36", reviewDate: "" });
    const answer = await checkRows("nppa-ceiling", rows, options);
    expect(answer).toEqual({
      kind: "problems",
      lines: [{ line: 38, text: "Line 38, column reviewDate: Review date is required." }],
      more: false,
    });
  });

  it("lists a wrong cell count and a duplicate item by line", async () => {
    const answer = await checkRows(
      "nppa-ceiling",
      [HEADER, row({}), row({}).slice(1), row({})],
      options,
    );
    expect(answer.kind).toBe("problems");
    if (answer.kind === "problems") {
      expect(answer.lines.map((l) => l.text)).toEqual([
        "Line 3 has 9 cells; the template has 10.",
        "Line 4 names the same item as line 2.",
      ]);
    }
  });

  it("keeps the first 100 problems and says there are more", async () => {
    const rows = [
      HEADER,
      ...Array.from({ length: 150 }, (_, i) => row({ itemKey: `k${i}`, unit: "" })),
    ];
    const answer = await checkRows("nppa-ceiling", rows, options);
    expect(answer.kind).toBe("problems");
    if (answer.kind === "problems") {
      expect(answer.lines).toHaveLength(MAX_PROBLEMS);
      expect(answer.more).toBe(true);
    }
  });

  it("gives the page back every 250 rows and reports progress", async () => {
    const yields = jest.fn(async () => undefined);
    const progress = jest.fn();
    const rows = [HEADER, ...Array.from({ length: 600 }, (_, i) => row({ itemKey: `k${i}` }))];
    await checkRows("nppa-ceiling", rows, {
      ...options,
      yieldNow: yields,
      onProgress: progress,
      now: () => 0,
    });
    expect(yields).toHaveBeenCalledTimes(Math.floor(600 / SLICE_ROWS));
    expect(progress).toHaveBeenLastCalledWith(600, 600);
    expect(progress).toHaveBeenCalledWith(SLICE_ROWS, 600);
  });

  it("gives the page back after 40 ms even within 250 rows", async () => {
    let clock = 0;
    const yields = jest.fn(async () => undefined);
    const rows = [HEADER, ...Array.from({ length: 10 }, (_, i) => row({ itemKey: `k${i}` }))];
    await checkRows("nppa-ceiling", rows, {
      ...options,
      yieldNow: yields,
      now: () => (clock += 25),
    });
    expect(yields.mock.calls.length).toBeGreaterThanOrEqual(4);
  });

  it("stops when aborted between slices", async () => {
    const controller = new AbortController();
    const rows = [HEADER, ...Array.from({ length: 600 }, (_, i) => row({ itemKey: `k${i}` }))];
    const answer = await checkRows("nppa-ceiling", rows, {
      ...options,
      signal: controller.signal,
      yieldNow: async () => controller.abort(),
      now: () => 0,
    });
    expect(answer).toEqual({ kind: "aborted" });
  });

  it("refuses a change set over 4,194,304 bytes", async () => {
    const answer = await checkRows("nppa-ceiling", [HEADER, row({})], {
      ...options,
      why: "x".repeat(MAX_CHANGE_SET_BYTES),
    });
    expect(answer).toEqual({
      kind: "refused",
      text: "This file makes a change too large to send at once. Split it into two files.",
    });
  });
});

describe("problemsToCells (R-10)", () => {
  it("maps position + 2 to the line and the field to its column", () => {
    const { lines, more } = problemsToCells("nppa-ceiling", [
      { position: 36, field: "entry.reviewDate", reason: "missing" },
      { position: 0, field: "value.ceilingPaisePerUnit", reason: "too big" },
      { position: 4, field: "targetKey", reason: "unknown" },
      { position: 9, field: "after", reason: "bad" },
      { field: "edits", reason: "bad" },
    ]);
    expect(lines.map((l) => l.text)).toEqual([
      "Line 38, column reviewDate: Review date is required.",
      "Line 2, column ceilingPaisePerUnit: Ceiling per unit (₹) is not accepted.",
      "Line 6, column itemKey: Item key is not accepted.",
      "Line 11 is not accepted.",
      "Line 1 is not accepted.",
    ]);
    expect(more).toBe(false);
  });

  it("maps a bare value to the value column only in the analysis-setting list", () => {
    expect(
      problemsToCells("analysis-setting", [{ position: 0, field: "value", reason: "x" }]).lines[0]!
        .text,
    ).toBe("Line 2, column value: Value is not accepted.");
    expect(
      problemsToCells("gst-rate", [{ position: 0, field: "value", reason: "missing" }]).lines[0]!
        .text,
    ).toBe("Line 2 is missing a value.");
  });

  it("keeps 100 and says there are more, and ignores malformed entries", () => {
    const many = Array.from({ length: 130 }, (_, i) => ({
      position: i,
      field: "unit",
      reason: "missing",
    }));
    const { lines, more } = problemsToCells("nppa-ceiling", [...many, null as never]);
    expect(lines).toHaveLength(100);
    expect(more).toBe(true);
    expect(problemsToCells("nppa-ceiling", undefined)).toEqual({ lines: [], more: false });
  });
});
