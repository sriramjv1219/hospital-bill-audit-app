// RecordBuilder tests (plan Step 17; functional-spec section 6.1 and scenarios S5, S7, S15, S16;
// BR5.1 to BR5.8, BR5.11 to BR5.14, BR6.1, BR6.2; NFR8.1, NFR14.2). Synthetic data only.
import type { Result } from "@/contracts/types/errors";
import type { CheckId, FindingId, LineId } from "@/contracts/types/ids";
import {
  buildRecord,
  dayOfStayOf,
  groupRowsOf,
  scrubPlace,
  stayOf,
  strictDate,
  strictPaise,
  strictQuantity,
  type BuiltRecord,
} from "@/units/feedback-insights/record/recordBuilder";
import { MAX_RECORD_BYTES, serialisedBytes } from "@/units/feedback-insights/model/record";
import { NOT_RECORDED } from "@/units/feedback-insights/model/storeRows";
import {
  CANARIES,
  consentedFinding,
  lineView,
  read,
  s5Input,
} from "@/tests/unit/feedback-insights/record/syntheticExtracts";

function built(result: Result<BuiltRecord>): BuiltRecord {
  if (!result.ok) throw new Error(`build failed: ${result.error.code}`);
  return result.value;
}

describe("RecordBuilder: S5 field by field", () => {
  const { sessionId, input } = s5Input();
  const { record, groups } = built(buildRecord(input));

  it("keeps the scrubbed hospital, the city, the age band and the gender", () => {
    expect(record.hospital).toBe("Sunrise Hospital, Banjara Hills");
    expect(record.city).toBe("Hyderabad");
    expect(record.ageBand).toBe("40-49");
    expect(record.gender).toBe("male");
  });

  it("keeps the stay as month and length, and the storing hour and delete-by (BR5.4, BR6.1, BR6.2)", () => {
    expect(record.admissionMonth).toBe("2026-03");
    expect(record.lengthOfStay).toBe(3);
    expect(record.storedHour).toBe("2026-03-06T14:00:00.000Z");
    expect(record.deleteBy).toBe("2026-06-04T14:00:00.000Z");
  });

  it("keeps the diagnoses and counts, and the plan answer (BR5.13, BR5.14)", () => {
    expect(record.diagnoses).toEqual(["Dengue fever"]);
    expect(record.procedures).toEqual([]);
    expect(record.diagnosesNotOnList).toBe(0);
    expect(record.planAnswer).toBe("talk-to-billing-desk");
  });

  it("stores lines by standard description and day of stay, with strict values (BR5.3, BR5.5)", () => {
    expect(record.lines).toEqual([
      {
        lineRef: "L1",
        description: "Unmatched Professional Fees line",
        category: "Professional Fees",
        dayOfStay: "2",
        netAmount: 150_000,
      },
      {
        lineRef: "L2",
        description: "Ceftriaxone 1 g injection",
        category: "Pharmacy (drugs)",
        dayOfStay: "before-admission",
        quantity: 2,
        unitRate: 12_050,
        netAmount: 24_100,
      },
      {
        lineRef: "L3",
        description: "Unmatched Medical Consumables line",
        category: "Medical Consumables",
        dayOfStay: "unknown",
        netAmount: 8_000,
      },
    ]);
  });

  it("stores the finding with its line refs and final rating, and no mark (BR5.2, BR5.11, BR5.12)", () => {
    expect(record.findings).toEqual([
      {
        findingRef: "F1",
        checkIds: ["chk_dup-01"],
        category: "Professional Fees",
        findingClass: "likely-error",
        confidence: "high",
        affectedAmount: 150_000,
        route: "ask-the-hospital",
        lineRefs: ["L1"],
        rating: "wrong",
        ratingReason: "amount-wrong",
      },
    ]);
  });

  it("holds no canary, ID, calendar date, time or never-copied field anywhere", () => {
    const text = JSON.stringify({ record, groups });
    for (const canary of CANARIES) expect(text).not.toContain(canary);
    expect(text).not.toContain(sessionId);
    for (const line of input.caseExtract.lines) expect(text).not.toContain(line.lineId);
    for (const f of input.findings) expect(text).not.toContain(f.findingId);
    for (const forbidden of ["2026-03-03", "2026-03-04", "2026-03-02", "10:30", "18:00"]) {
      expect(text).not.toContain(forbidden);
    }
    for (const forbidden of ["Synthetic Insurer", "Cash", 'Medical"', "at-discharge", "will-ask"]) {
      expect(text).not.toContain(forbidden);
    }
    expect(text).not.toMatch(/sourcePage|confidence"?:\s*0|confirmed|originalDescription|mark/);
  });

  it("explodes the finding into one group row per procedure and check ID (R-14)", () => {
    expect(groups).toEqual([
      {
        recordId: input.recordId,
        findingRef: "F1",
        procedure: NOT_RECORDED,
        checkId: "chk_dup-01",
        hospitalKey: "sunrise hospital, banjara hills",
        cityKey: "hyderabad",
        deleteBy: record.deleteBy,
        rating: "wrong",
        reason: "amount-wrong",
        recordFirst: true,
      },
    ]);
  });
});

describe("RecordBuilder: strict values (BR5.8, S7)", () => {
  it("leaves out an amount that fell back to the printed text, and keeps no copy of it", () => {
    const { input } = s5Input();
    const lines = [lineView({ netAmount: read("Rs. 1,2O0/-", 0.3) })];
    const { record } = built(
      buildRecord({ ...input, caseExtract: { ...input.caseExtract, lines }, findings: [] }),
    );
    expect(record.lines[0]).not.toHaveProperty("netAmount");
    expect(JSON.stringify(record)).not.toContain("1,2O0");
  });

  it.each([
    ["7500.00", 750_000],
    ["0.00", 0],
    ["-12.50", -1_250],
    ["0.05", 5],
  ])("parses the canonical amount %s", (text, paise) => {
    expect(strictPaise(text)).toBe(paise);
  });

  it.each(["7,500.00", "7500", "7500.0", "07500.00", "-0.00", "₹7500.00", " 7500.00", "1e3.00"])(
    "refuses the amount %s",
    (text) => {
      expect(strictPaise(text)).toBeUndefined();
    },
  );

  it("parses plain decimal quantities only", () => {
    expect(strictQuantity("2")).toBe(2);
    expect(strictQuantity("1.5")).toBe(1.5);
    for (const text of ["2 tabs", "-1", "1e2", "", "1,000", undefined]) {
      expect(strictQuantity(text)).toBeUndefined();
    }
  });

  it("parses valid calendar dates only", () => {
    expect(strictDate("2026-03-03")).toBe(Date.UTC(2026, 2, 3));
    for (const text of ["2026-02-30", "2026-13-01", "03/03/2026", "2026-3-3", "2026-03-03T00:00"]) {
      expect(strictDate(text)).toBeUndefined();
    }
  });

  it("leaves out a value that parses but does not fit its field (a negative tax)", () => {
    const { input } = s5Input();
    const lines = [lineView({ tax: read("-5.00") })];
    const { record } = built(
      buildRecord({ ...input, caseExtract: { ...input.caseExtract, lines }, findings: [] }),
    );
    expect(record.lines[0]).not.toHaveProperty("tax");
  });
});

describe("RecordBuilder: day of stay and the stay (BR5.3, BR5.4)", () => {
  const admission = Date.UTC(2026, 2, 3);

  it("dates lines by day of the stay", () => {
    expect(dayOfStayOf(admission, "2026-03-03")).toBe("1");
    expect(dayOfStayOf(admission, "2026-03-05")).toBe("3");
    expect(dayOfStayOf(admission, "2026-03-01")).toBe("before-admission");
    expect(dayOfStayOf(admission, undefined)).toBe("unknown");
    expect(dayOfStayOf(admission, "5 March")).toBe("unknown");
    expect(dayOfStayOf(undefined, "2026-03-05")).toBe("unknown");
  });

  it("gives month and length, 0 for a same-day stay and no length without discharge", () => {
    const caseOf = (admissionDate?: string, dischargeDate?: string) => ({
      billStageMismatch: false,
      ...(admissionDate ? { admissionDate: read(admissionDate) } : {}),
      ...(dischargeDate ? { dischargeDate: read(dischargeDate) } : {}),
    });
    expect(stayOf(caseOf("2026-03-30", "2026-04-02"))).toEqual({
      admissionMonth: "2026-03",
      lengthOfStay: 3,
    });
    expect(stayOf(caseOf("2026-03-30", "2026-03-30"))).toEqual({
      admissionMonth: "2026-03",
      lengthOfStay: 0,
    });
    expect(stayOf(caseOf("2026-03-30"))).toEqual({ admissionMonth: "2026-03" });
    expect(stayOf(caseOf("2026-03-30", "2026-03-29"))).toEqual({ admissionMonth: "2026-03" });
    expect(stayOf(caseOf("30/03/2026", "2026-04-02"))).toEqual({});
  });
});

describe("RecordBuilder: the scrub (BR5.6, S16)", () => {
  it.each([
    ["Sunrise Hospital, Banjara Hills", "Sunrise Hospital, Banjara Hills"],
    ["Hyderabad", "Hyderabad"],
    ["Sunrise Hospital, Banjara Hills, 500034", "Sunrise Hospital, Banjara Hills"],
    ["Sunrise Hospital 040-2345 6789", "Sunrise Hospital"],
    ["Sunrise Hospital ramesh.kumar@example.com", "Sunrise Hospital"],
    ["  Sunrise   Hospital  ", "Sunrise Hospital"],
    ["Sunrise Hospital (Unit 2)", "Sunrise Hospital (Unit 2)"],
    ["Sunrise Hospital (500034)", "Sunrise Hospital"],
    ["Sample Care Hospital (synthetic)", "Sample Care Hospital (synthetic)"],
    ["- Sunrise Hospital, -", "Sunrise Hospital"],
  ])("keeps %j as %j", (raw, kept) => {
    expect(scrubPlace(raw, 200)).toBe(kept);
  });

  it.each([
    "Dr Rao Clinic",
    "Mr. Ramesh Kumar",
    "Smt Lakshmi",
    "Baby of Priya",
    "B/O Priya",
    "UHID 77881",
    "Patient Name Ramesh",
    "Policy POL/4471",
    "Ph: 98765",
    "Reg 2026",
    "Sunrise 1234 Hospital",
    "@sunrise",
    "500034",
    "   ",
    "x".repeat(201),
  ])("leaves out %j", (raw) => {
    expect(scrubPlace(raw, 200)).toBeUndefined();
  });

  it("matches label words and titles as whole words only", () => {
    expect(scrubPlace("Drishti Eye Centre", 200)).toBe("Drishti Eye Centre");
    expect(scrubPlace("Mission Hospital", 200)).toBe("Mission Hospital");
    expect(scrubPlace("Iphone Clinic", 200)).toBe("Iphone Clinic");
  });

  it("leaves the hospital out of the record when it is a title (S16)", () => {
    const { input } = s5Input();
    const caseView = { ...input.caseExtract.case, hospitalName: read("Dr Rao Clinic") };
    const { record, groups } = built(
      buildRecord({ ...input, caseExtract: { ...input.caseExtract, case: caseView } }),
    );
    expect(record).not.toHaveProperty("hospital");
    expect(groups[0].hospitalKey).toBe(NOT_RECORDED);
  });

  it("applies the city limit of 100 characters", () => {
    expect(scrubPlace("y".repeat(100), 100)).toBe("y".repeat(100));
    expect(scrubPlace("y".repeat(101), 100)).toBeUndefined();
  });
});

describe("RecordBuilder: findings and ratings (BR5.2, BR5.7, BR5.12, S15)", () => {
  it("drops the rating of a removed finding and leaves a cleared finding unrated (S15)", () => {
    const { input } = s5Input();
    const kept = consentedFinding();
    const { record } = built(buildRecord({ ...input, findings: [kept] }));
    expect(record.findings).toHaveLength(1);
    expect(record.findings[0]).not.toHaveProperty("rating");
    expect(record.findings[0]).not.toHaveProperty("ratingReason");
  });

  it("drops a line ID with no matching line and keeps refs unique", () => {
    const { input } = s5Input();
    const first = input.caseExtract.lines[0].lineId;
    const stray = "lin_AAAAAAAAAAAAAAAAAAAAAA" as LineId;
    const f = consentedFinding({ lineIds: [first, stray, first] });
    const { record } = built(buildRecord({ ...input, findings: [f], ratings: [] }));
    expect(record.findings[0].lineRefs).toEqual(["L1"]);
  });

  it("keeps an age band of the n0-n9 form only, and leaves out the plan when none", () => {
    const { input } = s5Input();
    for (const band of ["34", "30-45", "31-39"]) {
      const caseView = { ...input.caseExtract.case, patientAgeBand: band };
      const { record } = built(
        buildRecord({
          ...input,
          planAnswer: undefined,
          caseExtract: { ...input.caseExtract, case: caseView },
        }),
      );
      expect(record).not.toHaveProperty("ageBand");
      expect(record).not.toHaveProperty("planAnswer");
    }
  });

  it("copies at most 10 procedures without duplicates", () => {
    const { input } = s5Input();
    const procedures = ["P0", "P0", ...Array.from({ length: 12 }, (_, i) => `P${i}`)];
    const { record } = built(
      buildRecord({
        ...input,
        caseExtract: {
          ...input.caseExtract,
          clinicalSummary: { ...input.caseExtract.clinicalSummary, procedures },
        },
      }),
    );
    expect(record.procedures).toEqual(Array.from({ length: 10 }, (_, i) => `P${i}`));
  });
});

describe("RecordBuilder: group rows (R-14, Q4 A)", () => {
  it("sets recordFirst on the lowest numeric finding index, so F2 comes before F10", () => {
    const { input } = s5Input();
    const findings = Array.from({ length: 10 }, (_, i) =>
      consentedFinding({ checkIds: [(i === 0 ? "chk_dup-02" : "chk_dup-01") as CheckId] }),
    );
    const { record } = built(buildRecord({ ...input, findings, ratings: [] }));
    const reversed = { ...record, findings: [...record.findings].reverse() };
    const rows = groupRowsOf(reversed);
    const first = rows.filter((r) => r.recordFirst && r.checkId === "chk_dup-01");
    expect(first.map((r) => r.findingRef)).toEqual(["F2"]);
  });

  it("removes duplicate check IDs and procedures before exploding", () => {
    const { input } = s5Input();
    const f = consentedFinding({
      checkIds: ["chk_dup-01", "chk_dup-01", "chk_dup-02"] as CheckId[],
    });
    const { record, groups } = built(
      buildRecord({
        ...input,
        findings: [f],
        ratings: [],
        caseExtract: {
          ...input.caseExtract,
          clinicalSummary: {
            ...input.caseExtract.clinicalSummary,
            procedures: ["Appendicectomy", "Cataract surgery"],
          },
        },
      }),
    );
    expect(record.procedures).toHaveLength(2);
    expect(groups).toHaveLength(4);
    expect(groups.every((g) => g.recordFirst)).toBe(true);
  });
});

describe("RecordBuilder: the record schema and 64 KB limit (NFR8.1, NFR14.2)", () => {
  it("refuses an oversize record with VALIDATION_FAILED", () => {
    const { input } = s5Input();
    const lines = Array.from({ length: 200 }, () =>
      lineView({
        standardDescription: "S".repeat(400),
        matchStatus: "name",
        category: "Pharmacy (drugs)",
      }),
    );
    const candidate = { ...input, caseExtract: { ...input.caseExtract, lines }, findings: [] };
    const result = buildRecord(candidate);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("VALIDATION_FAILED");
  });

  it("builds a record just under the limit", () => {
    const { input } = s5Input();
    const lines = Array.from({ length: 200 }, () =>
      lineView({
        standardDescription: "S".repeat(150),
        matchStatus: "name",
        category: "Pharmacy (drugs)",
      }),
    );
    const { record } = built(
      buildRecord({ ...input, caseExtract: { ...input.caseExtract, lines }, findings: [] }),
    );
    expect(serialisedBytes(record)).toBeLessThanOrEqual(MAX_RECORD_BYTES);
  });

  it("refuses a line whose category is not a standard category", () => {
    const { input } = s5Input();
    const lines = [lineView({ category: "Not a category" })];
    const result = buildRecord({
      ...input,
      caseExtract: { ...input.caseExtract, lines },
      findings: [],
    });
    expect(result.ok).toBe(false);
  });

  it("refuses a record ID that is not 22 URL-safe characters", () => {
    const { input } = s5Input();
    expect(buildRecord({ ...input, recordId: "short" }).ok).toBe(false);
  });

  it("refuses a rating whose finding ID is unknown without failing the record", () => {
    const { input, sessionId } = s5Input();
    const ratings = [
      ...input.ratings,
      {
        sessionId,
        findingId: "fnd_ZZZZZZZZZZZZZZZZZZZZZZ" as FindingId,
        rating: "helpful" as const,
      },
    ];
    const { record } = built(buildRecord({ ...input, ratings }));
    expect(record.findings).toHaveLength(1);
  });
});

// family-ui code generation Step 9 (CN-FU8; NFR8.7; Functional Design R-15): what feedback-insights
// stores holds neither the held-field list nor the MRP, from the real extract or a wider line.
describe("RecordBuilder and the CN-FU8 line fields", () => {
  it("stores no heldBy and no mrp, even when a line view carries them", () => {
    const { input } = s5Input();
    const wider = {
      ...input,
      caseExtract: {
        ...input.caseExtract,
        lines: input.caseExtract.lines.map((l) => ({
          ...l,
          mrp: read("99.00"),
          toConfirm: true,
          heldBy: [{ field: "mrp" as const, needsValue: false }],
        })),
      },
    };
    const { record, groups } = built(buildRecord(wider));
    const stored = JSON.stringify({ record, groups });
    expect(stored).not.toContain("heldBy");
    expect(stored).not.toContain("mrp");
    expect(stored).not.toContain("9900");
  });
});
