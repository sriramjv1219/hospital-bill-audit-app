// Scoring (accuracy-runner plan Step 8, "Scoring" and "Labels"; security-design.md section 4). Every
// line, bill and finding below is made up for software tests.
import fc from "fast-check";
import { lineKey, matchPage, type LineCells } from "@/scripts/lib/reader-accuracy";
import type { AnswerKeyFile, CoverageFile } from "@/units/accuracy-runner/runner/model/billFiles";
import {
  runFigures,
  outcomeOf,
  type AdmittedBill,
} from "@/units/accuracy-runner/runner/scoring/figures";
import { scoreFindings, type CheckedBill } from "@/units/accuracy-runner/runner/scoring/findings";
import {
  fractionOf,
  labelledLineCount,
  scoreBillLines,
} from "@/units/accuracy-runner/runner/scoring/lines";
import { BILL_A, BILL_B, BILL_C, LINE_1, LINE_2 } from "./samples";

const cells = (code: string, amount: string, extra: Record<string, string> = {}): LineCells => [
  { field: "code", text: code },
  { field: "net", text: amount },
  ...Object.entries(extra).map(([field, text]) => ({ field, text })),
];

const L1 = cells("RM001", "2,500.00");
const L2 = cells("LB201", "450.00");

function key(
  pages: {
    lines: LineCells[];
    features?: AnswerKeyFile["pages"][number]["lines"][number]["features"][];
  }[],
  id = BILL_A,
): AnswerKeyFile {
  return {
    schemaVersion: 1,
    testBillId: id,
    pages: pages.map((p, i) => ({
      pageNumber: i + 1,
      file: `pages/page-0${i + 1}.pdf`,
      lines: p.lines.map((c, j) => ({
        cells: c.map((x) => ({ ...x })),
        features: p.features?.[j] ?? [],
      })),
    })),
  } as AnswerKeyFile;
}

const coverage = (
  id: string,
  format: "pdf" | "photo",
  captureQuality: "digital" | "good" | "poor",
): CoverageFile => ({
  schemaVersion: 1,
  testBillId: id,
  state: "karnataka",
  hospitalType: "private",
  procedure: "fever-care",
  format,
  captureQuality,
});

const LINE_3 = "lin_3333333333333333333333";
const ref = (lineId: string) => ({
  lineId,
  billDocumentId: "bdc_DDDDDDDDDDDDDDDDDDDDDD",
  page: 1,
  position: { page: 1, box: { x: 0.1, y: 0.1, w: 0.5, h: 0.02 } },
});
const result = (lineIds: string[]) => ({
  resultKey: `CAL-01:${"0".repeat(32)}`,
  kind: "finding" as const,
  suggestedClass: "likely-error" as const,
  confidence: "high" as const,
  whoToAsk: "ask-the-hospital" as const,
  lineRefs: lineIds.map(ref),
  documentRefs: [],
  affectedAmount: 0,
  facts: {},
});
const finding = (checkId: string, lineIds: string[][] = [[]]) => ({
  checkId,
  outcome: "finding" as const,
  results: lineIds.map(result),
});
const noFinding = (checkId: string) => ({ checkId, outcome: "no-finding" as const });

const checked = (
  testBillId: string,
  issueLabels: CheckedBill["issueLabels"],
  outcomes: CheckedBill["outcomes"],
): CheckedBill => ({ testBillId, issueLabels, outcomes });

describe("line matching (section 4.1)", () => {
  it("scores two identical lines read once as one of two", () => {
    expect(matchPage([L1, L1], [L1])).toMatchObject({ correct: 1, total: 2, extra: 0 });
  });

  it("counts an extra line without changing the score", () => {
    const m = matchPage([L1, L2], [L1, L2, cells("XX999", "1.00")]);
    expect(m).toMatchObject({ correct: 2, total: 2, extra: 1, extraIndexes: [2] });
  });

  it("does not match swapped cells", () => {
    const swapped: LineCells = [
      { field: "code", text: "2,500.00" },
      { field: "net", text: "RM001" },
    ];
    expect(matchPage([L1], [swapped])).toMatchObject({ correct: 0, extra: 1, missedIndexes: [0] });
  });

  it("does not match a surplus non-empty cell", () => {
    expect(matchPage([L1], [cells("RM001", "2,500.00", { rate: "2,500.00" })])).toMatchObject({
      correct: 0,
      extra: 1,
    });
  });

  it("ignores empty cells on either side and the order of cells", () => {
    const withEmpty = cells("RM001", "2,500.00", { rate: "" });
    expect(matchPage([withEmpty], [[...L1].reverse()])).toMatchObject({ correct: 1, extra: 0 });
    expect(lineKey(withEmpty)).toBe(lineKey(L1));
  });

  it("counts a misread line once as missed and once as extra", () => {
    const m = matchPage([L1], [cells("RM001", "2,600.00")]);
    expect(m).toMatchObject({ correct: 0, total: 1, extra: 1 });
  });
});

describe("bill reading scores", () => {
  it("matches page by page and counts features, with an unread page read empty", () => {
    const k = key([
      { lines: [L1, L2], features: [["lakh-crore-grouping"], ["drug-line"]] },
      { lines: [L2], features: [["table-across-pages"]] },
    ]);
    const score = scoreBillLines(k, [[L1, cells("ZZ", "1.00")]]);
    expect(score).toMatchObject({ correct: 1, total: 3, extra: 1 });
    expect(score.features["lakh-crore-grouping"]).toEqual({ correct: 1, total: 1 });
    expect(score.features["drug-line"]).toEqual({ correct: 0, total: 1 });
    expect(score.features["table-across-pages"]).toEqual({ correct: 0, total: 1 });
    expect(score.features["handwritten-note"]).toEqual({ correct: 0, total: 0 });
    expect(score.missedLines.map((l) => l.page)).toEqual([1, 2]);
    expect(score.extraLines).toEqual([{ page: 1, cells: [...cells("ZZ", "1.00")] }]);
    expect(labelledLineCount(k)).toBe(3);
    expect(fractionOf(score)).toBeCloseTo(1 / 3);
    expect(fractionOf({ correct: 0, total: 0 })).toBe(0);
  });
});

describe("finding scores (section 4.2)", () => {
  it("a finding on the right bill but the wrong line is wrong", () => {
    const s = scoreFindings(
      ["chk_cal-01"],
      [
        checked(
          BILL_A,
          [{ checkId: "chk_cal-01", lineIds: [LINE_1] }],
          [finding("chk_cal-01", [[LINE_2]])],
        ),
      ],
    );
    expect(s.perCheck).toEqual([
      {
        checkId: "chk_cal-01",
        billsWithError: 1,
        billsWithout: 0,
        precision: 0,
        missedIssueRate: 1,
      },
    ]);
    expect(s.details.get(BILL_A)).toEqual({
      wrongFindings: [{ checkId: "chk_cal-01", lineIds: [LINE_2] }],
      missedIssues: [{ checkId: "chk_cal-01", lineIds: [LINE_1] }],
    });
  });

  it("a line finding naming one labelled line is correct", () => {
    const s = scoreFindings(
      ["chk_dup-01"],
      [
        checked(
          BILL_A,
          [{ checkId: "chk_dup-01", lineIds: [LINE_1, LINE_2] }],
          [finding("chk_dup-01", [[LINE_2, LINE_3]])],
        ),
      ],
    );
    expect(s.perCheck[0]).toMatchObject({ precision: 1, missedIssueRate: 0 });
  });

  it("a whole-bill finding matches by bill", () => {
    const s = scoreFindings(
      ["chk_cal-03"],
      [
        checked(
          BILL_A,
          [{ checkId: "chk_cal-03", lineIds: [] }],
          [finding("chk_cal-03", [[LINE_3]])],
        ),
        checked(BILL_B, [], [finding("chk_cal-03")]),
      ],
    );
    expect(s.perCheck[0]).toEqual({
      checkId: "chk_cal-03",
      billsWithError: 1,
      billsWithout: 1,
      precision: 0.5,
      missedIssueRate: 0,
    });
  });

  it("a missed issue raises the missed rate", () => {
    const s = scoreFindings(
      ["chk_los-01"],
      [
        checked(
          BILL_A,
          [{ checkId: "chk_los-01", lineIds: [LINE_1] }],
          [finding("chk_los-01", [[LINE_1]])],
        ),
        checked(BILL_B, [{ checkId: "chk_los-01", lineIds: [LINE_2] }], [noFinding("chk_los-01")]),
      ],
    );
    expect(s.perCheck[0]).toMatchObject({ precision: 1, missedIssueRate: 0.5, billsWithError: 2 });
    expect(s.details.get(BILL_B)!.missedIssues).toEqual([
      { checkId: "chk_los-01", lineIds: [LINE_2] },
    ]);
  });

  it("perCheck lists every snapshot check, sorted, including one with no findings", () => {
    const s = scoreFindings(
      ["chk_los-01", "chk_cal-01", "chk_doc-06", "chk_cal-01"],
      [checked(BILL_A, [], [finding("chk_doc-06"), finding("chk_zzz-99")])],
    );
    expect(s.perCheck.map((c) => c.checkId)).toEqual(["chk_cal-01", "chk_doc-06", "chk_los-01"]);
    expect(s.perCheck[0]).toEqual({
      checkId: "chk_cal-01",
      billsWithError: 0,
      billsWithout: 1,
      precision: 0,
      missedIssueRate: 0,
    });
  });
});

describe("empty cases (section 4.3)", () => {
  const read = (
    id: string,
    format: "pdf" | "photo",
    q: "digital" | "good" | "poor",
  ): AdmittedBill => ({
    testBillId: id,
    coverage: coverage(id, format, q),
    labelledLines: 1,
    reading: scoreBillLines(key([{ lines: [L1] }], id), [[L1]]),
    checks: checked(id, [], []),
  });

  it("a check with no findings has precision 0", () => {
    const f = runFigures([read(BILL_A, "pdf", "digital")], ["chk_cal-01"]);
    expect(f.perCheck[0].precision).toBe(0);
  });

  it("a check with no labelled issue has missedIssueRate 0 and billsWithError 0", () => {
    const f = runFigures([read(BILL_A, "pdf", "digital")], ["chk_cal-01"]);
    expect(f.perCheck[0]).toMatchObject({ missedIssueRate: 0, billsWithError: 0 });
  });

  it("a bill with no labelled lines is left out of perBill and both format figures, with its reason", () => {
    const empty: AdmittedBill = {
      testBillId: BILL_B,
      coverage: coverage(BILL_B, "pdf", "digital"),
      labelledLines: 0,
      reading: scoreBillLines(key([{ lines: [] }], BILL_B), [[]]),
      checks: checked(BILL_B, [], []),
    };
    const f = runFigures([read(BILL_A, "photo", "good"), empty], []);
    expect(f.perBill.map((b) => b.testBillId)).toEqual([BILL_A]);
    expect(f.lineAccuracyPdf).toBe(0);
    expect(f.outcomes).toContainEqual({
      testBillId: BILL_B,
      outcome: "no-labelled-lines",
      extraLines: 0,
    });
  });

  it("a format figure with no bills is 0 and named not measured", () => {
    const f = runFigures([read(BILL_A, "pdf", "digital")], []);
    expect(f.lineAccuracyPdf).toBe(1);
    expect(f.lineAccuracyPhoto).toBe(0);
    expect(f.notMeasured).toContain("lineAccuracyPhoto");
    expect(f.notMeasured).not.toContain("lineAccuracyPdf");
  });

  it("a feature with no lines is not measured", () => {
    const f = runFigures([read(BILL_A, "pdf", "digital")], []);
    expect(f.features["handwritten-note"]).toEqual({
      correct: 0,
      total: 0,
      fraction: 0,
      measured: false,
    });
    expect(f.notMeasured).toContain("feature:handwritten-note");
  });

  it("nothing scored when no bill feeds any figure", () => {
    expect(runFigures([], ["chk_cal-01"]).failure).toBe("nothing-scored");
    const failedBoth: AdmittedBill = {
      testBillId: BILL_A,
      coverage: coverage(BILL_A, "pdf", "digital"),
      labelledLines: 1,
    };
    expect(runFigures([failedBoth], []).failure).toBe("nothing-scored");
    expect(runFigures([read(BILL_A, "pdf", "digital")], []).failure).toBeUndefined();
  });

  it("a poor photo stays out of the photo figure", () => {
    const poor = read(BILL_B, "photo", "poor");
    const good = {
      ...read(BILL_A, "photo", "good"),
      reading: scoreBillLines(key([{ lines: [L1, L2] }]), [[L1]]),
    };
    const f = runFigures([good, poor], []);
    expect(f.lineAccuracyPhoto).toBe(0.5);
    expect(f.perBill.map((b) => b.testBillId)).toEqual([BILL_A, BILL_B]);
  });
});

describe("which bills feed which figure (section 4.2a)", () => {
  const labels = [{ checkId: "chk_cal-01", lineIds: [LINE_1] }];
  const base = (id: string): AdmittedBill => ({
    testBillId: id,
    coverage: coverage(id, "pdf", "digital"),
    labelledLines: 1,
    reading: scoreBillLines(key([{ lines: [L1] }], id), [[L1]]),
    checks: checked(id, labels, [finding("chk_cal-01", [[LINE_1]])]),
  });
  const feeds = (bill: AdmittedBill) => {
    const f = runFigures([bill], ["chk_cal-01"]);
    return {
      outcome: outcomeOf(bill),
      perBill: f.perBill.length === 1,
      perCheck: f.perCheck[0].billsWithError === 1,
      coverage: f.coverage.byFormat.pdf === 1,
    };
  };

  it("read and checked: perBill, perCheck and coverage", () => {
    expect(feeds(base(BILL_A))).toEqual({
      outcome: "scored",
      perBill: true,
      perCheck: true,
      coverage: true,
    });
  });

  it("no labelled lines: perCheck and coverage only", () => {
    const bill = {
      ...base(BILL_A),
      labelledLines: 0,
      reading: scoreBillLines(key([{ lines: [] }]), [[]]),
    };
    expect(feeds(bill)).toEqual({
      outcome: "no-labelled-lines",
      perBill: false,
      perCheck: true,
      coverage: true,
    });
  });

  it("reading failed: perCheck and coverage only", () => {
    const bill = { ...base(BILL_A), reading: undefined };
    expect(feeds(bill)).toEqual({
      outcome: "reader-failed",
      perBill: false,
      perCheck: true,
      coverage: true,
    });
  });

  it("checks failed: perBill and coverage only", () => {
    const bill = { ...base(BILL_A), checks: undefined };
    expect(feeds(bill)).toEqual({
      outcome: "checks-failed",
      perBill: true,
      perCheck: false,
      coverage: true,
    });
  });

  it("refused: never passed in, so it feeds nothing and coverage counts admitted bills only", () => {
    const f = runFigures([base(BILL_A), base(BILL_B)], ["chk_cal-01"]);
    expect(f.coverage.byFormat).toEqual({ pdf: 2 });
    expect(f.outcomes.map((o) => o.testBillId)).not.toContain(BILL_C);
    expect(f.detail.map((d) => d.testBillId)).toEqual([BILL_A, BILL_B]);
  });

  it("a refused labelled bill (bad-file, Q9 A) is not admitted: reading figures and coverage ignore it", () => {
    const without = runFigures([base(BILL_A)], ["chk_cal-01"]);
    const checksFailedB = runFigures(
      [base(BILL_A), { ...base(BILL_B), checks: undefined }],
      ["chk_cal-01"],
    );
    // checks-failed (a check run failing on an accepted labelled bill) still feeds reading and
    // coverage; a bad-file bill is never passed in, so it changes nothing.
    expect(checksFailedB.perBill).toHaveLength(2);
    expect(without.perBill.map((b) => b.testBillId)).toEqual([BILL_A]);
    expect(without.coverage.byFormat).toEqual({ pdf: 1 });
    expect(without.lineAccuracyPdf).toBe(runFigures([base(BILL_A)], []).lineAccuracyPdf);
  });
});

describe("labels are never written (NFR4.3)", () => {
  const deepFreeze = <T>(value: T): T => {
    if (value && typeof value === "object") {
      Object.values(value).forEach(deepFreeze);
      Object.freeze(value);
    }
    return value;
  };
  const text = fc.constantFrom("RM001", "LB201", "2,500.00", "450.00", "");
  const line = fc.array(fc.record({ field: fc.constantFrom("code", "net", "rate"), text }), {
    minLength: 1,
    maxLength: 3,
  });
  const lineId = fc.constantFrom(LINE_1, LINE_2, LINE_3);

  it("scoring never changes the answer key, the labels or the outcomes", () => {
    fc.assert(
      fc.property(
        fc.array(line, { maxLength: 5 }),
        fc.array(line, { maxLength: 5 }),
        fc.array(lineId, { maxLength: 2 }),
        fc.array(fc.array(lineId, { maxLength: 2 }), { maxLength: 3 }),
        (labelled, readLines, labelLines, findingLines) => {
          const answerKey = deepFreeze(key([{ lines: labelled }]));
          const labels = deepFreeze([{ checkId: "chk_cal-01", lineIds: labelLines }]);
          const outcomes = deepFreeze([finding("chk_cal-01", findingLines)]);
          const before = JSON.stringify({ answerKey, labels, outcomes });
          const bill: AdmittedBill = {
            testBillId: BILL_A,
            coverage: deepFreeze(coverage(BILL_A, "pdf", "digital")),
            labelledLines: labelledLineCount(answerKey),
            reading: scoreBillLines(answerKey, deepFreeze([readLines])),
            checks: checked(BILL_A, labels, outcomes),
          };
          const figures = runFigures([bill], ["chk_cal-01"]);
          // Returned report data is a copy: changing it leaves the labels unchanged.
          for (const d of figures.detail) for (const m of d.missedIssues) m.lineIds.push(LINE_3);
          return JSON.stringify({ answerKey, labels, outcomes }) === before;
        },
      ),
    );
  });
});
