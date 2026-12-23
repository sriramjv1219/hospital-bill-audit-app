// internal-ui code-generation Step 35 (W9 step 4; Q4; NFR1.4): the label form's state and the two
// bodies it builds, the loose draft and the strict envelope, checked against the contracts schema.
// Every value is made up.
import { LabelDraft, LabelEnvelope } from "@/contracts/server/schemas/operations";
import { MAX_ISSUE_LABELS, MAX_LINE_CELLS } from "@/contracts/shared/testSet/testSet";
import {
  billText,
  emptyForm,
  formOf,
  labelledBillTemplate,
  labelReducer,
  readPositions,
  toDraft,
  toEnvelope,
  UNPARSED_KEY,
  type LabelFormState,
} from "@/units/internal-ui/labelling/labelState";

const BILL = "tbl_NNNNNNNNNNNNNNNNNNNNNN";
const filled = (): LabelFormState => {
  let s = emptyForm([1, 2]);
  s = labelReducer(s, { type: "add-line", page: 1 });
  s = labelReducer(s, {
    type: "cell",
    page: 1,
    line: 0,
    cell: 0,
    patch: { field: "amount", text: "1,25,000.00" },
  });
  s = labelReducer(s, { type: "feature", page: 1, line: 0, feature: "lakh-crore-grouping" });
  s = labelReducer(s, { type: "add-line", page: 2 });
  s = labelReducer(s, {
    type: "cell",
    page: 2,
    line: 0,
    cell: 0,
    patch: { field: "description", text: "Room rent" },
  });
  s = labelReducer(s, { type: "add-issue" });
  s = labelReducer(s, {
    type: "issue",
    index: 0,
    patch: { checkId: "chk_los-01", lines: "1:1, 2:1" },
  });
  return labelReducer(s, { type: "bill", text: labelledBillTemplate(BILL) });
};

describe("labelReducer", () => {
  it("replaces only the changed line's object on a keystroke", () => {
    const before = filled();
    const after = labelReducer(before, {
      type: "cell",
      page: 1,
      line: 0,
      cell: 0,
      patch: { text: "x" },
    });
    expect(after.pages[1]![0]).not.toBe(before.pages[1]![0]);
    expect(after.pages[2]).toBe(before.pages[2]);
    expect(after.issues).toBe(before.issues);
    expect(after.pages[1]![0]!.cells[0]).toEqual({ field: "amount", text: "x" });
  });

  it("adds and removes lines, cells, features and issues within the limits", () => {
    let s = filled();
    s = labelReducer(s, { type: "add-cell", page: 1, line: 0 });
    expect(s.pages[1]![0]!.cells).toHaveLength(2);
    s = labelReducer(s, { type: "remove-cell", page: 1, line: 0, cell: 1 });
    expect(s.pages[1]![0]!.cells).toHaveLength(1);
    s = labelReducer(s, { type: "feature", page: 1, line: 0, feature: "lakh-crore-grouping" });
    expect(s.pages[1]![0]!.features).toEqual([]);
    s = labelReducer(s, { type: "remove-line", page: 2, line: 0 });
    expect(s.pages[2]).toEqual([]);
    s = labelReducer(s, { type: "remove-issue", index: 0 });
    expect(s.issues).toEqual([]);
    for (let i = 0; i < MAX_LINE_CELLS + 3; i += 1)
      s = labelReducer(s, { type: "add-cell", page: 1, line: 0 });
    expect(s.pages[1]![0]!.cells).toHaveLength(MAX_LINE_CELLS);
    for (let i = 0; i < MAX_ISSUE_LABELS + 3; i += 1) s = labelReducer(s, { type: "add-issue" });
    expect(s.issues).toHaveLength(MAX_ISSUE_LABELS);
  });

  it("keeps feature tags in the shared order and ignores pages the bill does not have", () => {
    let s = filled();
    s = labelReducer(s, { type: "feature", page: 1, line: 0, feature: "drug-line" });
    s = labelReducer(s, { type: "feature", page: 1, line: 0, feature: "handwritten-note" });
    expect(s.pages[1]![0]!.features).toEqual([
      "lakh-crore-grouping",
      "handwritten-note",
      "drug-line",
    ]);
    expect(labelReducer(s, { type: "add-line", page: 9 })).toBe(s);
    expect(labelReducer(s, { type: "cell", page: 1, line: 7, cell: 0, patch: {} })).toBe(s);
    expect(labelReducer(s, { type: "remove-line", page: 9, line: 0 })).toBe(s);
    const other = emptyForm([3]);
    expect(labelReducer(s, { type: "replace", form: other })).toBe(other);
  });
});

describe("the bodies the form builds", () => {
  it("builds a strict envelope the contracts schema accepts", () => {
    const built = toEnvelope(filled(), [1, 2]);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(LabelEnvelope.safeParse(built.envelope).success).toBe(true);
    expect(built.envelope.issueLabels).toEqual([
      {
        checkId: "chk_los-01",
        lines: [
          { page: 1, line: 1 },
          { page: 2, line: 1 },
        ],
      },
    ]);
  });

  it("builds a loose draft the contracts draft schema accepts, even half typed", () => {
    let s = labelReducer(filled(), { type: "bill", text: '{"schemaVersion": 1, "case": ' });
    s = labelReducer(s, { type: "issue", index: 0, patch: { lines: "1:" } });
    const draft = toDraft(s, [1, 2]);
    expect(LabelDraft.safeParse(draft).success).toBe(true);
    expect(draft.labelledBill).toEqual({ [UNPARSED_KEY]: '{"schemaVersion": 1, "case": ' });
    expect(toDraft(emptyForm([1]), [1]).labelledBill).toEqual({});
    expect(
      toDraft(labelReducer(emptyForm([1]), { type: "bill", text: "[1]" }), [1]).labelledBill,
    ).toEqual({
      [UNPARSED_KEY]: "[1]",
    });
  });

  it("opens a draft as it was typed, and a submitted envelope from its positions", () => {
    const s = filled();
    const back = formOf(toDraft(s, [1, 2]), [1, 2]);
    expect(back.issues[0]!.lines).toBe("1:1, 2:1");
    expect(back.pages[1]![0]!.cells).toEqual(s.pages[1]![0]!.cells);
    expect(JSON.parse(back.labelledBill)).toEqual(JSON.parse(s.labelledBill));
    const envelope = toEnvelope(s, [1, 2]);
    const fromSubmitted = formOf(envelope.ok ? envelope.envelope : {}, [1, 2]);
    expect(fromSubmitted.issues[0]!.lines).toBe("1:1, 2:1");
    expect(billText({ [UNPARSED_KEY]: "{ half" })).toBe("{ half");
    expect(billText(undefined)).toBe("");
  });

  it("leaves out malformed parts and pages the bill does not have", () => {
    const form = formOf(
      {
        pageLines: [
          { pageNumber: 9, lines: [{ cells: [] }] },
          {
            pageNumber: 1,
            lines: [{ cells: [{ field: 1 }, null], features: ["drug-line", "made-up"] }],
          },
          "x",
        ],
        issueLabels: [{ checkId: 5, lines: [{ page: 1, line: 1 }, null] }, null],
      },
      [1],
    );
    expect(Object.keys(form.pages)).toEqual(["1"]);
    expect(form.pages[1]![0]!.cells).toEqual([{ field: "", text: "" }]);
    expect(form.pages[1]![0]!.features).toEqual(["drug-line"]);
    expect(form.issues).toEqual([expect.objectContaining({ checkId: "", lines: "1:1" })]);
    expect(formOf(null, [1]).pages[1]).toEqual([]);
  });

  it("lists every problem before submitting: JSON, cells, checks, positions and pages", () => {
    let s = labelReducer(filled(), { type: "bill", text: "not json" });
    s = labelReducer(s, {
      type: "cell",
      page: 1,
      line: 0,
      cell: 0,
      patch: { field: "1bad", text: "x".repeat(2001) },
    });
    s = labelReducer(s, { type: "add-issue" });
    s = labelReducer(s, {
      type: "issue",
      index: 1,
      patch: { checkId: "chk_los-01", lines: "3:1" },
    });
    s = labelReducer(s, { type: "add-issue" });
    s = labelReducer(s, { type: "issue", index: 2, patch: { checkId: "LOS-01", lines: "one" } });
    const built = toEnvelope(s, [1, 2]);
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.problems.map((p) => p.text).sort()).toEqual(
      [
        "internal.label.bill-json",
        "internal.label.cell-field",
        "internal.label.cell-text",
        "internal.label.check-twice",
        "internal.label.position-missing",
        "internal.label.check-id",
        "internal.label.positions",
      ].sort(),
    );
    const none = toEnvelope(labelReducer(emptyForm([]), { type: "bill", text: "{}" }), []);
    expect(none).toEqual({
      ok: false,
      problems: [{ where: "pageLines", text: "internal.label.no-pages" }],
    });
  });

  it("reads line positions", () => {
    expect(readPositions(" 1:2 ,3:4,")).toEqual([
      { page: 1, line: 2 },
      { page: 3, line: 4 },
    ]);
    expect(readPositions("")).toEqual([]);
    expect(readPositions("1-2")).toBeUndefined();
  });

  it("starts a labelled bill from the template with the bill's ID and no machine values", () => {
    const template = JSON.parse(labelledBillTemplate(BILL));
    expect(template).toEqual({
      schemaVersion: 1,
      testBillId: BILL,
      case: { detailsConfirmed: true, billStageMismatch: false, unassessedAmount: 0 },
      billDocuments: [],
      paymentReceipts: [],
      implantEvidence: [],
    });
  });
});
