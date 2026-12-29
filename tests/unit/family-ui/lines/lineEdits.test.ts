// family-ui code generation Step 36 (W15 steps 3 and 5; BR6.3, BR6.6, BR6.9; FD R-16; S12, S15):
// what the line editor sends, and what Undo sends back. Synthetic lines only.
import {
  editFields,
  lineEdits,
  replacedValue,
  startValue,
  undoEdits,
} from "@/units/family-ui/lines/lineEdits";
import { billLine } from "../../../fixtures/synthetic/family-ui/reports";

const sure = (value: string) => ({ value, confidence: 0.99, confirmed: false });

describe("editFields (BR6.9)", () => {
  it("always offers the five fields, in the fixed order", () => {
    expect(editFields(billLine(1))).toEqual([
      "description",
      "serviceDate",
      "quantity",
      "unitRate",
      "netAmount",
    ]);
  });

  it("adds gross amount, discount, tax and MRP only when the line has them", () => {
    const fields = editFields(billLine(1, { discount: sure("100.00"), mrp: sure("50.00") }));
    expect(fields).toContain("discount");
    expect(fields).toContain("mrp");
    expect(fields).not.toContain("tax");
    expect(fields).not.toContain("grossAmount");
  });
});

describe("startValue and replacedValue", () => {
  it("opens a date as DD/MM/YYYY and money as read", () => {
    const line = billLine(1, { serviceDate: sure("2026-10-10") });
    expect(startValue(line, "serviceDate")).toBe("10/10/2026");
    expect(startValue(line, "netAmount")).toBe("4000.00");
    expect(startValue(billLine(2), "serviceDate")).toBe("");
  });

  it("opens a 2,000-character line text with its first 500 characters", () => {
    const line = billLine(1, { originalDescription: "A".repeat(2000) });
    expect(startValue(line, "description")).toHaveLength(500);
    expect(replacedValue(line, "description")).toBeUndefined();
  });

  it("holds the replaced value in the unit PATCH takes", () => {
    const line = billLine(1, { serviceDate: sure("2026-10-10") });
    expect(replacedValue(line, "netAmount")).toBe("400000");
    expect(replacedValue(line, "serviceDate")).toBe("2026-10-10");
    expect(replacedValue(line, "quantity")).toBe("1");
    expect(replacedValue(line, "description")).toBe("SYN ITEM 1 (made up)");
    expect(replacedValue(billLine(2, { unitRate: sure("1.250") }), "unitRate")).toBeUndefined();
    expect(replacedValue(billLine(3, { serviceDate: sure("10 Oct") }), "serviceDate")).toBe(
      undefined,
    );
    expect(replacedValue(billLine(4), "tax")).toBeUndefined();
  });
});

describe("lineEdits (S12, S15)", () => {
  it("S12: '1,840' is sent as 184000 paise, with the value it replaces", () => {
    expect(lineEdits(billLine(1), { netAmount: "1,840" })).toEqual({
      edits: [{ field: "netAmount", newValue: "184000", replaced: "400000" }],
    });
  });

  it("S15: '28,000' is 2800000 paise; Indian grouping '1,00,000' is accepted too", () => {
    expect(lineEdits(billLine(1), { unitRate: "28,000" })).toEqual({
      edits: [{ field: "unitRate", newValue: "2800000", replaced: "400000" }],
    });
    expect(lineEdits(billLine(1), { unitRate: "1,00,000" })).toEqual({
      edits: [{ field: "unitRate", newValue: "10000000", replaced: "400000" }],
    });
  });

  it("refuses '28k' and an empty amount, and sends nothing", () => {
    expect(lineEdits(billLine(1), { netAmount: "28k" })).toEqual({
      problems: { netAmount: "family.lines.need-number" },
    });
    expect(lineEdits(billLine(1), { unitRate: " ", netAmount: "1,840" })).toEqual({
      problems: { unitRate: "family.lines.need-number" },
    });
  });

  it("allows a minus sign on the net amount only (a credit, FD R-16)", () => {
    expect(lineEdits(billLine(1), { netAmount: "-500" })).toEqual({
      edits: [{ field: "netAmount", newValue: "-50000", replaced: "400000" }],
    });
    expect(lineEdits(billLine(1), { unitRate: "-500" })).toEqual({
      problems: { unitRate: "family.lines.need-number" },
    });
  });

  it("sends the date as YYYY-MM-DD and refuses a date it cannot read", () => {
    expect(lineEdits(billLine(1), { serviceDate: "11/10/2026" })).toEqual({
      edits: [{ field: "serviceDate", newValue: "2026-10-11" }],
    });
    expect(lineEdits(billLine(1), { serviceDate: "31/02/2026" })).toEqual({
      problems: { serviceDate: "family.confirm.need-date" },
    });
  });

  it("sends nothing for untouched fields or a value typed back the same", () => {
    expect(lineEdits(billLine(1), {})).toEqual({ edits: [] });
    expect(lineEdits(billLine(1), { netAmount: "4,000" })).toEqual({ edits: [] });
  });

  it("saves a long line text's first 500 characters as the family's own", () => {
    const line = billLine(1, { originalDescription: "B".repeat(2000) });
    expect(lineEdits(line, {})).toEqual({
      edits: [{ field: "description", newValue: "B".repeat(500) }],
    });
    expect(lineEdits(line, { description: "" })).toEqual({
      problems: { description: "family.confirm.need-description" },
    });
  });

  it("keeps markup in a line text as plain text", () => {
    expect(lineEdits(billLine(1), { description: "<b>ROOM</b>" })).toEqual({
      edits: [{ field: "description", newValue: "<b>ROOM</b>", replaced: "SYN ITEM 1 (made up)" }],
    });
  });
});

describe("undoEdits (BR6.6)", () => {
  it("sends each replaced value back in the fixed field order", () => {
    expect(undoEdits({ netAmount: "400000", description: "SYN" })).toEqual([
      { field: "description", newValue: "SYN" },
      { field: "netAmount", newValue: "400000" },
    ]);
    expect(undoEdits(undefined)).toEqual([]);
  });
});
