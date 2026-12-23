// internal-ui code-generation Step 21 (W6; security-design section 7): typed text to the API's
// values, the fields read from the CN-IU6 schemas, one edit from a form, and the API's problems
// mapped to inputs. Synthetic data only: every key and value is invented.
import { TextEncoder } from "node:util";
import { LabellingValue, REFERENCE_VALUES } from "@/contracts/shared/library/values";
import {
  dayMonthYearToIso,
  isoToDayMonthYear,
  MAX_PAISE,
  paiseToRupees,
  rupeesToPaise,
  toDecimal,
  toList,
  toWhole,
  toWord,
} from "@/units/internal-ui/library/convert";
import { bodyBytes, buildEdit, type EditShape } from "@/units/internal-ui/library/edits";
import {
  CATALOGUE_FIELDS,
  convertField,
  fieldText,
  LABELLING_FIELDS,
  needsUnit,
  referenceFields,
} from "@/units/internal-ui/library/fields";
import {
  convertReasonText,
  fieldLabel,
  fieldProblemText,
  problemColumn,
  problemInput,
  problemReasonText,
  problemsOf,
} from "@/units/internal-ui/library/problems";
import {
  itemRowsOf,
  itemStart,
  nextOf,
  toItemRow,
  valueSummary,
} from "@/units/internal-ui/library/items";

Object.assign(globalThis, { TextEncoder });
const OWNER = "stf_SyntheticSetupOwner001";
const provenance = {
  source: "Synthetic source",
  effectiveFrom: "01/04/2026",
  owner: OWNER,
  reviewDate: "01/04/2027",
};

describe("convert", () => {
  it("reads rupees with lakh grouping into whole paise", () => {
    expect(rupeesToPaise("1,25,000.50")).toEqual({ ok: true, value: 12_500_050 });
    expect(rupeesToPaise("0.5")).toEqual({ ok: true, value: 50 });
    expect(rupeesToPaise("125000")).toEqual({ ok: true, value: 12_500_000 });
  });

  it.each(["1,25,000.505", "-1", "1e5", ",100", "100,", "1,,0", "1,.5", "abc", "1 000"])(
    "refuses %p as rupees",
    (text) => expect(rupeesToPaise(text)).toEqual({ ok: false, reason: "rupees" }),
  );

  it("refuses an empty amount as required and one over the limit", () => {
    expect(rupeesToPaise(" ")).toEqual({ ok: false, reason: "required" });
    expect(rupeesToPaise(String(MAX_PAISE / 100 + 1))).toEqual({ ok: false, reason: "rupees" });
  });

  it("writes paise as rupees with en-IN grouping", () => {
    expect(paiseToRupees(12_500_050)).toBe("1,25,000.50");
    expect(paiseToRupees(5)).toBe("0.05");
  });

  it("reads DD/MM/YYYY into ISO, checking the day exists", () => {
    expect(dayMonthYearToIso("1/4/2026")).toEqual({ ok: true, value: "2026-04-01" });
    expect(dayMonthYearToIso("31/02/2026")).toEqual({ ok: false, reason: "date" });
    expect(dayMonthYearToIso("2026-04-01")).toEqual({ ok: false, reason: "date" });
    expect(dayMonthYearToIso("01/01/1899")).toEqual({ ok: false, reason: "date" });
    expect(dayMonthYearToIso("")).toEqual({ ok: false, reason: "required" });
    expect(isoToDayMonthYear("2026-04-01")).toBe("01/04/2026");
    expect(isoToDayMonthYear("not a date")).toBe("not a date");
  });

  it("reads whole numbers, decimals and words within bounds", () => {
    expect(toWhole("12", 1, 365)).toEqual({ ok: true, value: 12 });
    expect(toWhole("1.5")).toEqual({ ok: false, reason: "whole" });
    expect(toWhole("400", 1, 365)).toEqual({ ok: false, reason: "value" });
    expect(toDecimal("0.18", 0, 1)).toEqual({ ok: true, value: 0.18 });
    expect(toDecimal("1,5")).toEqual({ ok: false, reason: "number" });
    expect(toDecimal("2", 0, 1)).toEqual({ ok: false, reason: "value" });
    expect(toWord("female", ["female", "male"])).toEqual({ ok: true, value: "female" });
    expect(toWord("x", ["female"])).toEqual({ ok: false, reason: "word" });
    expect(toList(" a ;; b ", ";")).toEqual(["a", "b"]);
  });
});

describe("fields from the CN-IU6 schemas", () => {
  it("types each list's value fields", () => {
    expect(referenceFields("nppa-ceiling")).toEqual([
      { name: "ceilingPaisePerUnit", kind: "paise", optional: false, min: 0, max: 100_000_000_000 },
    ]);
    expect(referenceFields("gst-rate")[0]).toMatchObject({ name: "rate", kind: "decimal" });
    expect(referenceFields("grievance-timeline").map((f) => f.kind)).toEqual(["word", "whole"]);
    const restriction = referenceFields("item-profile-restriction");
    expect(restriction[0]).toMatchObject({ name: "genders", kind: "words", optional: true });
    expect(referenceFields("keyword-rule").map((f) => f.kind)).toEqual(["word", "list", "list"]);
    expect(referenceFields("unknown-list")).toEqual([]);
  });

  it("types an analysis setting by its declaration", () => {
    expect(referenceFields("analysis-setting", "dayConvention")[0]).toMatchObject({ kind: "word" });
    expect(referenceFields("analysis-setting", "no-such-setting")).toEqual([
      { name: "value", kind: "text", optional: false },
    ]);
  });

  it("knows which lists need a unit and reads the catalogue and labelling fields", () => {
    expect(needsUnit("nppa-ceiling")).toBe(true);
    expect(needsUnit("gst-rate")).toBe(false);
    expect(CATALOGUE_FIELDS.find((f) => f.name === "hospitalCodes")).toMatchObject({
      kind: "pairs",
      parts: ["hospital", "code"],
    });
    expect(LABELLING_FIELDS.map((f) => f.kind)).toEqual(["words", "boolean", "paise"]);
  });

  it("converts each kind and writes it back for the form", () => {
    const pairs = CATALOGUE_FIELDS.find((f) => f.name === "hospitalCodes")!;
    expect(convertField(pairs, "Synthetic Hospital | SH-1")).toEqual({
      ok: true,
      value: [{ hospital: "Synthetic Hospital", code: "SH-1" }],
    });
    expect(convertField(pairs, "no bar")).toEqual({ ok: false, reason: "value" });
    const flag = LABELLING_FIELDS[1]!;
    expect(convertField(flag, "yes")).toEqual({ ok: true, value: true });
    expect(convertField(flag, "maybe")).toEqual({ ok: false, reason: "word" });
    const money = LABELLING_FIELDS[2]!;
    expect(convertField(money, "")).toEqual({ ok: true, value: undefined });
    expect(fieldText(money, 12_500_050)).toBe("1,25,000.50");
    expect(fieldText(pairs, [{ hospital: "H", code: "C" }])).toBe("H | C");
    expect(fieldText(flag, true)).toBe("true");
    expect(convertField({ name: "m", kind: "map", optional: false }, "a: 1\nb: 2")).toEqual({
      ok: true,
      value: { a: "1", b: "2" },
    });
    expect(fieldText({ name: "m", kind: "map", optional: false }, { a: "1" })).toBe("a: 1");
  });
});

describe("buildEdit", () => {
  const reference: EditShape = {
    targetType: "reference-item",
    list: "nppa-ceiling",
    fields: referenceFields("nppa-ceiling"),
    withUnit: true,
    flat: false,
    valueSchema: REFERENCE_VALUES["nppa-ceiling"],
  };
  const labelling: EditShape = {
    targetType: "labelling-settings",
    fields: LABELLING_FIELDS,
    withUnit: false,
    flat: true,
    valueSchema: LabellingValue,
  };

  it("nests a reference item's value with its unit beside it", () => {
    expect(
      buildEdit(reference, {
        operation: "replace",
        itemKey: "synthetic-drug",
        beforeRevision: 2,
        values: { ceilingPaisePerUnit: "10.00" },
        unit: "vial",
        provenance,
      }),
    ).toEqual({
      ok: true,
      edit: {
        targetType: "reference-item",
        targetKey: "nppa-ceiling/synthetic-drug",
        operation: "replace",
        beforeRevision: 2,
        after: {
          value: { ceilingPaisePerUnit: 1000 },
          unit: "vial",
          source: "Synthetic source",
          effectiveFrom: "2026-04-01",
          owner: OWNER,
          reviewDate: "2027-04-01",
        },
      },
    });
  });

  it("sends a flat after for the labelling settings under the key settings", () => {
    const built = buildEdit(labelling, {
      operation: "replace",
      itemKey: "",
      beforeRevision: 1,
      values: { complexCategories: "", medicalNecessityIsComplex: "no", complexValueThreshold: "" },
      provenance,
    });
    expect(built.ok && built.edit.targetKey).toBe("settings");
    expect(built.ok && built.edit.after).toMatchObject({
      complexCategories: [],
      medicalNecessityIsComplex: false,
      owner: OWNER,
    });
  });

  it("names every missing field and a review date before the effective date", () => {
    const built = buildEdit(reference, {
      operation: "add",
      itemKey: "",
      values: { ceilingPaisePerUnit: "" },
      provenance: { ...provenance, reviewDate: "01/01/2026", owner: "not-a-staff-id" },
    });
    expect(built).toEqual({
      ok: false,
      problems: [
        { field: "itemKey", reason: "required" },
        { field: "ceilingPaisePerUnit", reason: "required" },
        { field: "owner", reason: "value" },
        { field: "reviewDate", reason: "review-before" },
        { field: "unit", reason: "required" },
      ],
    });
  });

  it("refuses a bad key and a replace without its version; an end sends only the date", () => {
    const bad = buildEdit(reference, {
      operation: "replace",
      itemKey: "a/b",
      values: {},
      provenance,
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.problems).toEqual(
        expect.arrayContaining([
          { field: "itemKey", reason: "key" },
          { field: "beforeRevision", reason: "required" },
        ]),
      );
    }
    expect(
      buildEdit(reference, {
        operation: "end",
        itemKey: "k",
        beforeRevision: 4,
        endOn: "31/12/2026",
        values: {},
        provenance: {},
      }),
    ).toEqual({
      ok: true,
      edit: {
        targetType: "reference-item",
        targetKey: "nppa-ceiling/k",
        operation: "end",
        beforeRevision: 4,
        endOn: "2026-12-31",
      },
    });
  });

  it("runs the value's own schema over the converted value", () => {
    const shape: EditShape = {
      targetType: "reference-item",
      list: "item-profile-restriction",
      fields: referenceFields("item-profile-restriction"),
      withUnit: false,
      flat: false,
      valueSchema: REFERENCE_VALUES["item-profile-restriction"],
    };
    const built = buildEdit(shape, {
      operation: "add",
      itemKey: "k",
      values: { ageBands: "abc" },
      provenance,
    });
    expect(built).toEqual({ ok: false, problems: [{ field: "ageBands", reason: "value" }] });
  });

  it("measures a body in UTF-8 bytes", () => {
    expect(bodyBytes({ a: "₹" })).toBe(JSON.stringify({ a: "₹" }).length + 2);
  });
});

describe("problems", () => {
  it("keeps well-formed problems only", () => {
    expect(
      problemsOf([
        { position: 1, field: "x", reason: "r", extra: 1 },
        { position: -1 },
        { position: 1.5, key: "k" },
      ]),
    ).toEqual([{ position: 1, field: "x", reason: "r" }, {}, { key: "k" }]);
    expect(problemsOf(undefined)).toEqual([]);
  });

  it("maps a field to its CSV column and its form input", () => {
    expect(problemColumn("value.keywords[3]", "keyword-rule")).toBe("keywords");
    expect(problemColumn("entry.owner", "gst-rate")).toBe("owner");
    expect(problemColumn("somethingElse", "gst-rate")).toBeUndefined();
    expect(problemColumn(undefined, "gst-rate")).toBeUndefined();
    expect(problemInput("synonyms.3", { flat: true })).toBe("synonyms");
    expect(problemInput("after", { flat: true })).toBeUndefined();
    expect(problemInput("entry.targetKey", { flat: true })).toBe("itemKey");
    expect(problemInput("value.rate", { flat: false, list: "gst-rate" })).toBe("rate");
  });

  it("uses fixed words, never the server's reason", () => {
    expect(problemReasonText("missing")).toBe("a value is required");
    expect(problemReasonText("<b>server text</b>")).toBe("is not accepted");
    expect(convertReasonText("not-allowed")).toBe("must be empty for this operation");
    expect(fieldLabel("ceilingPaisePerUnit")).toBe("Ceiling per unit (₹)");
    expect(fieldLabel("reviewDate")).toBe("Review date");
    expect(fieldProblemText("effectiveFrom", "date")).toBe(
      "Effective from must be a date as DD/MM/YYYY.",
    );
    expect(fieldProblemText("x", "review-before")).toBe(
      "The review date can't be before the effective date.",
    );
    expect(fieldProblemText("rate", "whole")).toBe("Rate must be a whole number.");
    expect(fieldProblemText("rate", "number")).toBe("Rate must be a number.");
  });
});

describe("item rows", () => {
  const raw = {
    itemType: "reference-item",
    itemKey: "nppa-ceiling/synthetic-drug",
    revision: 3,
    ended: false,
    value: { value: { ceilingPaisePerUnit: 1000 }, unit: "vial" },
    source: "s",
    effectiveFrom: "2026-04-01",
    owner: OWNER,
    reviewDate: "2027-04-01",
  };

  it("reads a reference row with its nested value and unit, and skips ended rows", () => {
    expect(toItemRow(raw, true)).toMatchObject({
      key: "synthetic-drug",
      unit: "vial",
      value: { ceilingPaisePerUnit: 1000 },
    });
    expect(
      itemRowsOf(
        { rows: [raw, { ...raw, itemKey: "nppa-ceiling/old", ended: true }, "junk"] },
        true,
      ),
    ).toHaveLength(1);
    expect(itemRowsOf(null, true)).toEqual([]);
    expect(toItemRow({ itemKey: "", revision: 1 }, false)).toBeUndefined();
  });

  it("answers the next cursor and the form's starting values", () => {
    expect(nextOf({ next: "abc" })).toBe("abc");
    expect(nextOf({ next: "" })).toBeUndefined();
    expect(itemStart(toItemRow(raw, true)!)).toMatchObject({
      itemKey: "synthetic-drug",
      revision: 3,
      unit: "vial",
    });
  });

  it("summarises values with money in rupees and cuts long lines", () => {
    expect(valueSummary(referenceFields("nppa-ceiling"), { ceilingPaisePerUnit: 1000 })).toBe(
      "Ceiling per unit (₹): 10.00",
    );
    const long = valueSummary([{ name: "name", kind: "text", optional: false }], {
      name: "x".repeat(300),
    });
    expect(long).toHaveLength(160);
  });
});
