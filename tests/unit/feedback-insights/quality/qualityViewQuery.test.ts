// QualityViewQuery tests (plan Step 19; functional spec section 8; S12; BR7.1 to BR7.4; CN-28,
// CN-34; NFR Design R-02, R-15). Synthetic records only.
import type { Result } from "@/contracts/types/errors";
import { ok } from "@/contracts/server/errors/result";
import { GroupedRatings } from "@/contracts/server/schemas/shapes";
import {
  QUALITY_VIEW_LIMIT_MS,
  createQualityViewQuery,
  foldRows,
} from "@/units/feedback-insights/quality/qualityViewQuery";
import { InMemoryRecordStore } from "@/units/feedback-insights/store/inMemoryRecordStore";
import type { GroupedCountRow } from "@/units/feedback-insights/store/recordStore";
import { registerFeedbackInsightsLabels } from "@/units/feedback-insights/telemetry/labels";
import { captureLogs, type CapturedLogs } from "@/tests/unit/contracts/harness/logCapture";
import {
  syntheticGroups,
  syntheticRecord,
  type SyntheticRecordInput,
} from "@/tests/unit/feedback-insights/store/syntheticRecords";

const NOW = Date.UTC(2026, 2, 6, 12);
const clock = { now: () => NOW };

async function storeWith(records: Omit<SyntheticRecordInput, "now">[]) {
  const store = new InMemoryRecordStore({ clock });
  for (const input of records) {
    const record = syntheticRecord({ now: NOW, ...input });
    const stored = await store.storeRecord(record, syntheticGroups(record));
    if (!stored.ok) throw new Error(stored.error.code);
  }
  return store;
}

const code = (r: Result<unknown>) => (r.ok ? "OK" : r.error.code);

const group = (over: Partial<Extract<GroupedCountRow, { rowKind: "group" }>> = {}) =>
  ({
    rowKind: "group",
    hospitalKey: "sunrise hospital",
    cityKey: "hyderabad",
    procedure: "Appendicectomy",
    checkId: "chk_dup-01",
    records: 5,
    findings: 6,
    ratings: { helpful: 1, notHelpful: 1, wrong: 2, unrated: 2 },
    reasons: { "amount-wrong": 2, "too-small": 1 },
    ...over,
  }) as const;
const emptyOther = {
  rowKind: "other",
  records: 0,
  findings: null,
  ratings: null,
  reasons: null,
} as const;
const total = (records: number | null) => ({ rowKind: "total", records }) as const;

let logs: CapturedLogs;
beforeAll(() => registerFeedbackInsightsLabels());
beforeEach(() => (logs = captureLogs()));
afterEach(() => {
  logs.stop();
  jest.useRealTimers();
});

describe("QualityViewQuery", () => {
  it("S12: 7 records in one group, 2 at a rare procedure in Other, the total hidden", async () => {
    const common = { hospital: "Sunrise Hospital", city: "Hyderabad" };
    const store = await storeWith([
      ...Array.from({ length: 7 }, () => ({ ...common, procedures: ["Appendicectomy"] })),
      ...Array.from({ length: 2 }, () => ({ ...common, procedures: ["Rare procedure"] })),
    ]);
    const view = await createQualityViewQuery({ reader: store, clock }).groupedRatings();
    expect(view).toEqual(
      ok({
        threshold: 5,
        totalRecords: "hidden",
        groups: [
          {
            hospital: "sunrise hospital",
            city: "hyderabad",
            procedure: "Appendicectomy",
            checkId: "chk_dup-01",
            records: 7,
            findings: 7,
            ratings: { helpful: 0, notHelpful: 0, wrong: 0, unrated: 7 },
            reasons: {},
          },
        ],
        other: { records: "fewer than 5" },
      }),
    );
  });

  it("shows the total and Other's counts once Other holds 5 or more records", async () => {
    const store = await storeWith([
      ...Array.from({ length: 5 }, () => ({ procedures: ["A"] })),
      ...Array.from({ length: 5 }, (_, i) => ({
        procedures: [`Rare ${i}`],
        findings: [{ rating: "wrong" as const, reason: "amount-wrong" as const }],
      })),
    ]);
    const view = await createQualityViewQuery({ reader: store, clock }).groupedRatings();
    expect(view.ok && view.value.totalRecords).toBe(10);
    expect(view.ok && view.value.other).toEqual({
      records: 5,
      findings: 5,
      ratings: { helpful: 0, notHelpful: 0, wrong: 5, unrated: 0 },
      reasons: { "amount-wrong": 5 },
    });
  });

  it("answers an empty view for an empty store", async () => {
    const store = await storeWith([]);
    const view = await createQualityViewQuery({ reader: store, clock }).groupedRatings();
    expect(view).toEqual(ok({ threshold: 5, totalRecords: 0, groups: [], other: { records: 0 } }));
  });

  it("a time-out at 15 s answers INTERNAL with no partial counts", async () => {
    jest.useFakeTimers();
    const reader = { groupedCounts: () => new Promise<never>(() => undefined) };
    const pending = createQualityViewQuery({ reader, clock }).groupedRatings();
    await jest.advanceTimersByTimeAsync(QUALITY_VIEW_LIMIT_MS);
    const result = await pending;
    expect(result).toEqual({
      ok: false,
      error: { code: "INTERNAL", reason: "quality view timed out" },
    });
    expect(QUALITY_VIEW_LIMIT_MS).toBe(15_000);
  });

  it.each([
    [
      "a store failure",
      async () => ({ ok: false, error: { code: "STORE_UNAVAILABLE", reason: "x" } }),
    ],
    ["a thrown read", async () => Promise.reject(new Error("boom"))],
  ])("%s answers INTERNAL", async (_name, groupedCounts) => {
    const reader = { groupedCounts } as never;
    expect(code(await createQualityViewQuery({ reader, clock }).groupedRatings())).toBe("INTERNAL");
  });

  it("logs one feedback.call line with its duration, and its code on failure (CN-38)", async () => {
    const store = await storeWith([]);
    await createQualityViewQuery({ reader: store, clock }).groupedRatings();
    const failing = { groupedCounts: async () => ok([]) };
    await createQualityViewQuery({ reader: failing, clock }).groupedRatings();
    const calls = logs.lines().filter((l) => l.event === "feedback.call");
    expect(calls).toEqual([
      expect.objectContaining({
        feedbackOperation: "groupedRatings",
        durationMs: expect.any(Number),
      }),
      expect.objectContaining({ feedbackOperation: "groupedRatings", code: "INTERNAL" }),
    ]);
    expect(calls[0]).not.toHaveProperty("code");
  });
});

describe("the second fold (foldRows)", () => {
  it("accepts consistent rows", () => {
    expect(foldRows([group(), emptyOther, total(5)])).toMatchObject({ totalRecords: 5 });
  });

  it.each<[string, GroupedCountRow[]]>([
    ["a missing total", [group(), emptyOther]],
    ["a missing Other", [group(), total(5)]],
    ["two totals", [group(), emptyOther, total(5), total(5)]],
    ["a group under 5 records", [group({ records: 4 }), emptyOther, total(5)]],
    ["ratings that do not add up to the findings", [group({ findings: 7 }), emptyOther, total(5)]],
    ["more records than findings", [group({ records: 9, findings: 6 }), emptyOther, total(9)]],
    [
      "more wrong reasons than wrong ratings",
      [group({ reasons: { "amount-wrong": 3 } }), emptyOther, total(5)],
    ],
    [
      "more not-helpful reasons than not-helpful ratings",
      [group({ reasons: { "too-small": 2 } }), emptyOther, total(5)],
    ],
    ["an unknown reason", [group({ reasons: { nonsense: 1 } as never }), emptyOther, total(5)]],
    ["a zero reason count", [group({ reasons: { "amount-wrong": 0 } }), emptyOther, total(5)]],
    ["a repeated group", [group(), group(), emptyOther, total(5)]],
    ["a total below the largest group", [group({ records: 6, findings: 6 }), emptyOther, total(5)]],
    ["a hidden total with an empty Other", [group(), emptyOther, total(null)]],
    [
      "a shown total while Other holds 1 to 4",
      [group(), { ...emptyOther, records: null }, total(9)],
    ],
    ["Other with records but no counts", [group(), { ...emptyOther, records: 6 }, total(11)]],
    ["a check ID that is not one", [group({ checkId: "Ramesh" }), emptyOther, total(5)]],
  ])("refuses %s", (_name, rows) => {
    expect(foldRows(rows)).toBeUndefined();
  });

  it("answers INTERNAL when the store's rows disagree", async () => {
    const reader = {
      groupedCounts: async () => ok([group({ findings: 9 }), emptyOther, total(5)]),
    };
    expect(code(await createQualityViewQuery({ reader, clock }).groupedRatings())).toBe("INTERNAL");
  });

  it("the output schema refuses any record ID, line, amount, day, age band, gender or plan answer", () => {
    const view = foldRows([group(), emptyOther, total(5)])!;
    for (const extra of [
      { recordId: "AAAAAAAAAAAAAAAAAAAAAA" },
      { lines: [] },
      { affectedAmount: 100 },
      { dayOfStay: "1" },
      { ageBand: "30-39" },
      { gender: "female" },
      { planAnswer: "not-decided" },
    ]) {
      expect(GroupedRatings.safeParse({ ...view, ...extra }).success).toBe(false);
      expect(
        GroupedRatings.safeParse({ ...view, groups: [{ ...view.groups[0], ...extra }] }).success,
      ).toBe(false);
    }
  });
});
