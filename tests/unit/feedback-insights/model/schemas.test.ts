// Step 5: the feedback-insights data model (NFR7.2, NFR7.3, NFR7.4, NFR8.1, NFR14.2; BR1.3, BR5.1,
// BR5.2, BR6.1, BR6.2). Synthetic values only.
import { PlanBody, RatingBody } from "@/contracts/server/schemas/requests";
import {
  ClearRatingInput,
  RateFindingInput,
  RecordPlanInput,
} from "@/contracts/server/schemas/operations";
import { GroupedRatings } from "@/contracts/server/schemas/shapes";
import { newId } from "@/contracts/server/ids/newId";
import {
  MAX_RECORD_BYTES,
  RecordFinding,
  StoredCaseRecord,
  deleteByOf,
  serialisedBytes,
  storedHourOf,
} from "@/units/feedback-insights/model/record";
import { DeletionRun, GroupRow } from "@/units/feedback-insights/model/storeRows";
import {
  FeedbackRateCount,
  FindingRating,
  PlanAnswer,
  RecordWriteToken,
} from "@/units/feedback-insights/model/sessionRows";

const HOUR = 60 * 60 * 1000;
const STORED = Date.UTC(2026, 0, 1, 14);
const RECORD_ID = "AbCdEfGhIjKlMnOpQrStUv";

function record(overrides: Record<string, unknown> = {}) {
  return {
    recordId: RECORD_ID,
    schemaVersion: 1,
    storedHour: new Date(STORED).toISOString(),
    deleteBy: new Date(deleteByOf(STORED)).toISOString(),
    hospital: "Sunrise Hospital, Banjara Hills",
    city: "Hyderabad",
    ageBand: "30-39",
    gender: "female",
    admissionMonth: "2026-01",
    lengthOfStay: 3,
    procedures: ["Appendectomy"],
    diagnoses: [],
    proceduresNotOnList: 0,
    diagnosesNotOnList: 1,
    planAnswer: "talk-to-billing-desk",
    lines: [
      {
        lineRef: "L1",
        description: "Unmatched Pharmacy (drugs) line",
        category: "Pharmacy (drugs)",
        dayOfStay: "1",
        quantity: 2,
        netAmount: 12_000,
      },
    ],
    findings: [
      {
        findingRef: "F1",
        checkIds: ["chk_dup-01"],
        category: "Pharmacy (drugs)",
        findingClass: "likely-error",
        confidence: "high",
        affectedAmount: 6_000,
        route: "ask-the-hospital",
        lineRefs: ["L1"],
        rating: "wrong",
        ratingReason: "amount-wrong",
      },
    ],
    ...overrides,
  };
}

describe("rating and plan bodies (CN-27; BR1.3)", () => {
  it("accept valid codes and refuse unknown fields and codes", () => {
    expect(RatingBody.safeParse({ rating: "helpful" }).success).toBe(true);
    expect(RatingBody.safeParse({ rating: "wrong", fixedReason: "amount-wrong" }).success).toBe(
      true,
    );
    expect(RatingBody.safeParse({ rating: "great" }).success).toBe(false);
    expect(RatingBody.safeParse({ rating: "wrong", fixedReason: "because" }).success).toBe(false);
    expect(RatingBody.safeParse({ rating: "helpful", note: "x" }).success).toBe(false);
    expect(PlanBody.safeParse({ answer: "pay-as-billed" }).success).toBe(true);
    expect(PlanBody.safeParse({ answer: "sue" }).success).toBe(false);
    expect(PlanBody.safeParse({ answer: "pay-as-billed", x: 1 }).success).toBe(false);
  });

  it("refuse a reason with helpful and a reason of another rating", () => {
    expect(RatingBody.safeParse({ rating: "helpful", fixedReason: "too-small" }).success).toBe(
      false,
    );
    expect(RatingBody.safeParse({ rating: "wrong", fixedReason: "too-small" }).success).toBe(false);
    expect(
      RatingBody.safeParse({ rating: "not-helpful", fixedReason: "amount-wrong" }).success,
    ).toBe(false);
  });

  it("carry the same checks into the operation inputs (CN-26)", () => {
    const sessionId = newId("SessionId");
    const findingId = newId("FindingId");
    const base = { sessionId, findingId, rating: "wrong", fixedReason: "amount-wrong" };
    expect(RateFindingInput.safeParse(base).success).toBe(true);
    expect(RateFindingInput.safeParse({ ...base, fixedReason: "too-small" }).success).toBe(false);
    expect(ClearRatingInput.safeParse({ sessionId, findingId }).success).toBe(true);
    expect(ClearRatingInput.safeParse({ sessionId, findingId, rating: "wrong" }).success).toBe(
      false,
    );
    expect(RecordPlanInput.safeParse({ sessionId, answer: "not-decided" }).success).toBe(true);
    expect(RecordPlanInput.safeParse({ sessionId, answer: "later" }).success).toBe(false);
  });
});

describe("the stored record (BR5.1, BR6.1, BR6.2; NFR14.2)", () => {
  it("accepts a valid synthetic record", () => {
    expect(StoredCaseRecord.safeParse(record()).success).toBe(true);
  });

  it("refuses an unknown field at every level", () => {
    expect(StoredCaseRecord.safeParse(record({ sessionId: newId("SessionId") })).success).toBe(
      false,
    );
    const [line] = record().lines;
    expect(
      StoredCaseRecord.safeParse(record({ lines: [{ ...line, originalDescription: "x" }] }))
        .success,
    ).toBe(false);
    const [finding] = record().findings;
    expect(
      StoredCaseRecord.safeParse(record({ findings: [{ ...finding, mark: "will-ask" }] })).success,
    ).toBe(false);
  });

  it("refuses a deleteBy that is not storedHour plus 90 days, and a storedHour with minutes", () => {
    expect(
      StoredCaseRecord.safeParse(
        record({ deleteBy: new Date(deleteByOf(STORED) + 1000).toISOString() }),
      ).success,
    ).toBe(false);
    const late = STORED + 30 * 60 * 1000;
    expect(
      StoredCaseRecord.safeParse(
        record({
          storedHour: new Date(late).toISOString(),
          deleteBy: new Date(deleteByOf(late)).toISOString(),
        }),
      ).success,
    ).toBe(false);
  });

  it("refuses an unknown schema version", () => {
    expect(StoredCaseRecord.safeParse(record({ schemaVersion: 2 })).success).toBe(false);
  });

  it("refuses refs out of order and a finding naming no line (BR5.2)", () => {
    const [line] = record().lines;
    expect(
      StoredCaseRecord.safeParse(record({ lines: [{ ...line, lineRef: "L2" }] })).success,
    ).toBe(false);
    const [finding] = record().findings;
    expect(
      StoredCaseRecord.safeParse(record({ findings: [{ ...finding, lineRefs: ["L9"] }] })).success,
    ).toBe(false);
  });

  it("accepts a record of exactly 64 KB and refuses one byte more", () => {
    const base = record({ hospital: "x" });
    const padding = MAX_RECORD_BYTES - serialisedBytes(base);
    // Pad through the line descriptions (at most 2,000 characters each).
    const lines: Record<string, unknown>[] = [];
    let left = padding;
    let index = 0;
    const line = record().lines[0];
    const emptyBytes = serialisedBytes({ ...line, lineRef: "L1", description: "" }) + 1;
    lines.push(line);
    while (left > 0) {
      index += 1;
      const ref = `L${index + 1}`;
      const overhead = emptyBytes + (ref.length - 2);
      const text = Math.min(2000, left - overhead);
      if (text < 1) break;
      lines.push({ ...line, lineRef: ref, description: "d".repeat(text) });
      left -= overhead + text;
    }
    const exact = record({ hospital: "x", lines });
    const size = serialisedBytes(exact);
    const fixed = { ...exact, hospital: "x".repeat(1 + (MAX_RECORD_BYTES - size)) };
    expect(serialisedBytes(fixed)).toBe(MAX_RECORD_BYTES);
    expect(StoredCaseRecord.safeParse(fixed).success).toBe(true);
    const over = { ...fixed, hospital: `${fixed.hospital}x` };
    expect(serialisedBytes(over)).toBe(MAX_RECORD_BYTES + 1);
    expect(StoredCaseRecord.safeParse(over).success).toBe(false);
  });

  it("refuses more than 200 lines, more than 50 findings and duplicate procedures", () => {
    const line = record().lines[0];
    const lines = Array.from({ length: 201 }, (_, i) => ({ ...line, lineRef: `L${i + 1}` }));
    expect(StoredCaseRecord.safeParse(record({ lines })).success).toBe(false);
    const finding = record().findings[0];
    const findings = Array.from({ length: 51 }, (_, i) => ({
      ...finding,
      findingRef: `F${i + 1}`,
    }));
    expect(StoredCaseRecord.safeParse(record({ findings })).success).toBe(false);
    expect(StoredCaseRecord.safeParse(record({ procedures: ["A", "A"] })).success).toBe(false);
  });

  it("keeps only a 10-year age band (BR5.7)", () => {
    expect(StoredCaseRecord.safeParse(record({ ageBand: "60-69" })).success).toBe(true);
    expect(StoredCaseRecord.safeParse(record({ ageBand: "34" })).success).toBe(false);
    expect(StoredCaseRecord.safeParse(record({ ageBand: "30-45" })).success).toBe(false);
  });

  it("refuses a rating reason without a rating or of another rating", () => {
    const finding = record().findings[0];
    expect(RecordFinding.safeParse({ ...finding, rating: undefined }).success).toBe(false);
    expect(RecordFinding.safeParse({ ...finding, ratingReason: "too-small" }).success).toBe(false);
    expect(
      RecordFinding.safeParse({ ...finding, rating: undefined, ratingReason: undefined }).success,
    ).toBe(true);
  });

  it("rounds the storing hour down and sets deleteBy 90 days later (BR6.1, BR6.2)", () => {
    const at = Date.UTC(2026, 0, 1, 14, 59, 59, 999);
    expect(storedHourOf(at)).toBe(STORED);
    expect(new Date(deleteByOf(STORED)).toISOString()).toBe("2026-04-01T14:00:00.000Z");
    expect(deleteByOf(STORED) - STORED).toBe(90 * 24 * HOUR);
  });
});

describe("store rows and session rows", () => {
  const sessionId = newId("SessionId");

  it("accept valid synthetic rows and refuse unknown fields", () => {
    const row = {
      recordId: RECORD_ID,
      findingRef: "F1",
      procedure: "(not recorded)",
      checkId: "chk_dup-01",
      hospitalKey: "sunrise hospital",
      cityKey: "hyderabad",
      deleteBy: "2026-04-01T14:00:00.000Z",
      recordFirst: true,
    };
    expect(GroupRow.safeParse(row).success).toBe(true);
    expect(GroupRow.safeParse({ ...row, sessionId }).success).toBe(false);
    expect(
      DeletionRun.safeParse({
        ranAt: "2026-04-01T14:00:00Z",
        recordsDeleted: 3,
        status: "succeeded",
      }).success,
    ).toBe(true);
    expect(
      DeletionRun.safeParse({ ranAt: "2026-04-01T14:00:00Z", recordsDeleted: 3, status: "ok" })
        .success,
    ).toBe(false);
    expect(PlanAnswer.safeParse({ sessionId, answer: "not-decided" }).success).toBe(true);
    expect(RecordWriteToken.safeParse({ sessionId, recordId: "short" }).success).toBe(false);
    expect(
      FeedbackRateCount.safeParse({ sessionId, windowStart: "2026-01-01T14:00:00Z", count: 0 })
        .success,
    ).toBe(false);
  });

  it("refuse a rating reason that does not fit the rating (BR1.3)", () => {
    const findingId = newId("FindingId");
    expect(FindingRating.safeParse({ sessionId, findingId, rating: "helpful" }).success).toBe(true);
    expect(
      FindingRating.safeParse({ sessionId, findingId, rating: "helpful", fixedReason: "too-small" })
        .success,
    ).toBe(false);
  });
});

describe("the grouped ratings shape (CN-28)", () => {
  it("accepts counts only and refuses a small group or a shown total with a small Other", () => {
    const ratings = { helpful: 1, notHelpful: 0, wrong: 1, unrated: 3 };
    const group = {
      hospital: "sunrise hospital",
      city: "hyderabad",
      procedure: "(not recorded)",
      checkId: "chk_dup-01",
      records: 5,
      findings: 5,
      ratings,
      reasons: { "amount-wrong": 1 },
    };
    const ok = { threshold: 5, totalRecords: 5, groups: [group], other: { records: 0 } };
    expect(GroupedRatings.safeParse(ok).success).toBe(true);
    expect(GroupedRatings.safeParse({ ...ok, groups: [{ ...group, records: 4 }] }).success).toBe(
      false,
    );
    expect(
      GroupedRatings.safeParse({
        ...ok,
        totalRecords: "hidden",
        other: { records: "fewer than 5" },
      }).success,
    ).toBe(true);
    expect(GroupedRatings.safeParse({ ...ok, other: { records: 3 } }).success).toBe(false);
    expect(
      GroupedRatings.safeParse({ ...ok, groups: [{ ...group, recordId: RECORD_ID }] }).success,
    ).toBe(false);
  });
});
