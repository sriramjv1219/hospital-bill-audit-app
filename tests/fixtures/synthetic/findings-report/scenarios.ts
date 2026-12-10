// SYNTHETIC - NOT REAL DATA. The business scenarios S1 to S11 and S13 to S21 and the worked
// examples of findings-report functional-spec sections 11 and 12, as made-up bill details plus
// check outcomes. Every name, number and line is invented (team.md Testing Posture).
import type { GrievanceStepKey } from "@/contracts/server/vocabulary/vocabulary";
import type {
  CheckOutcome,
  LineDigest,
  ReportBillDetailsInput,
  RuleSnapshot,
  RunPurpose,
} from "@/contracts/types/shapes";
import {
  billDetails,
  did,
  fid,
  line,
  outcome,
  result,
  snapshot,
} from "@/tests/fixtures/synthetic/findings-report/builders";

/** One scenario: what a build is given. */
export interface Scenario {
  readonly name: string;
  readonly details: ReportBillDetailsInput;
  readonly outcomes: CheckOutcome[];
  readonly snapshot: RuleSnapshot;
  readonly purpose: RunPurpose;
  readonly timelines: { step: GrievanceStepKey; days: number }[];
}

/** Rupees to paise. */
export const rs = (rupees: number) => Math.round(rupees * 100);

/** Every step of the ladder with a published deadline. */
export const ALL_TIMELINES: { step: GrievanceStepKey; days: number }[] = [
  { step: "billing-desk", days: 2 },
  { step: "patient-relations", days: 7 },
  { step: "medical-superintendent", days: 15 },
  { step: "state-authority", days: 30 },
  { step: "nppa", days: 30 },
  { step: "consumer-commission", days: 90 },
];

function scenario(
  name: string,
  details: ReportBillDetailsInput,
  outcomes: CheckOutcome[],
  extra: Partial<Omit<Scenario, "name" | "details" | "outcomes">> = {},
): Scenario {
  const codes = [...new Set(outcomes.map((o) => o.checkId.slice(4).toUpperCase()))];
  return {
    name,
    details,
    outcomes,
    snapshot: extra.snapshot ?? snapshot(codes),
    purpose: extra.purpose ?? "full",
    timelines: extra.timelines ?? ALL_TIMELINES,
  };
}

/** A line with a set description and category. */
function item(
  n: number,
  rupees: number,
  description: string,
  extra: Partial<LineDigest> = {},
): LineDigest {
  return line(n, rs(rupees), { descriptionAsRead: description, ...extra });
}

// ---------- S1: 12 identical glove lines on one day (worked example, BR3.1) ----------

export function s1Gloves(): Scenario {
  const gloves = Array.from({ length: 12 }, (_, i) => item(i + 1, 150, "GLOVES STERILE 7.5"));
  const shares = [0, ...Array.from({ length: 11 }, () => rs(150))];
  return scenario("S1 duplicate gloves", billDetails(gloves), [
    outcome("DUP-01", [result("DUP-01", gloves, { shares })]),
  ]);
}

// ---------- S2: the same drug above its ceiling on three days (worked example) ----------

export function s2DrugDays(): Scenario {
  const days = [
    item(1, 1200, "PARACETAMOL 500 INJ", {
      category: "Pharmacy (drugs)",
      serviceDate: "2026-03-10",
    }),
    item(2, 1200, "PARACETAMOL 500 INJ", {
      category: "Pharmacy (drugs)",
      serviceDate: "2026-03-11",
    }),
    item(3, 2400, "PARACETAMOL 500 INJ", {
      category: "Pharmacy (drugs)",
      serviceDate: "2026-03-12",
    }),
  ];
  return scenario("S2 drug above ceiling on three days", billDetails(days), [
    outcome("RX-02", [
      result("RX-02", days, {
        shares: [rs(200), rs(200), rs(400)],
        reference: { list: "nppa-ceiling", version: "2026-11", itemKey: "PCM-500-INJ" },
      }),
    ]),
  ]);
}

// ---------- S3: a duplicate ICU charge ----------

export function s3IcuDuplicate(): Scenario {
  const icu = [
    item(1, 8000, "ICU BED CHARGES", { category: "ICU/HDU" }),
    item(2, 8000, "ICU BED CHARGES", { category: "ICU/HDU" }),
  ];
  return scenario("S3 duplicate ICU charge", billDetails(icu), [
    outcome("DUP-01", [result("DUP-01", icu, { shares: [0, rs(8000)] })]),
  ]);
}

// ---------- S4: no findings and nothing withheld ----------

export function s4NoFindings(): Scenario {
  const lines = [item(1, 5000, "ROOM RENT"), item(2, 1000, "NURSING CHARGES")];
  return scenario("S4 no findings", billDetails(lines), [
    outcome("DUP-01", []),
    outcome("CAL-01", []),
    outcome("DOC-03", [], {
      outcome: "could-not-run",
      reasonNotRun: "missing-document",
      missingInput: "discharge-summary",
    }),
  ]);
}

// ---------- S5: only low-confidence findings ----------

export function s5OnlyLow(): Scenario {
  const lines = [
    item(1, 900, "SYRINGE 5ML"),
    item(2, 600, "COTTON ROLL"),
    item(3, 10000, "ROOM RENT"),
  ];
  return scenario("S5 only low-confidence findings", billDetails(lines), [
    outcome("CAL-01", [
      result("CAL-01", [lines[0]], { shares: [rs(300)], confidence: "low" }),
      result("CAL-01", [lines[1]], {
        shares: [rs(200)],
        confidence: "low",
        suggestedClass: "worth-asking",
      }),
    ]),
  ]);
}

// ---------- S6: the case is marked Already paid ----------

export function s6AlreadyPaid(): Scenario {
  const lines = [item(1, 150, "GLOVES STERILE 7.5"), item(2, 150, "GLOVES STERILE 7.5")];
  return scenario("S6 already paid", billDetails(lines, { billStage: "already-paid" }), [
    outcome("DUP-01", [result("DUP-01", lines, { shares: [0, rs(150)] })]),
  ]);
}

// ---------- S7: the patient has passed away (the audience is given when content is read) ----------

export function s7Bereaved(): Scenario {
  return { ...s6AlreadyPaid(), name: "S7 bereaved family" };
}

// ---------- S8: a line correction after marks were made ----------

/** The bill before and after the family corrects line 3's amount (BR2.5). */
export function s8Correction(): { before: Scenario; after: Scenario } {
  const gloves = [item(1, 150, "GLOVES STERILE 7.5"), item(2, 150, "GLOVES STERILE 7.5")];
  const syringe = item(3, 900, "SYRINGE 5ML");
  const before = scenario("S8 before the correction", billDetails([...gloves, syringe]), [
    outcome("DUP-01", [result("DUP-01", gloves, { shares: [0, rs(150)] })]),
    outcome("CAL-01", [result("CAL-01", [syringe], { shares: [rs(300)] })]),
  ]);
  const corrected = { ...syringe, netAmount: rs(600) };
  const after = scenario("S8 after the correction", billDetails([...gloves, corrected]), [
    outcome("DUP-01", [result("DUP-01", gloves, { shares: [0, rs(150)] })]),
    outcome("CAL-01", []),
  ]);
  return { before, after };
}

// ---------- S9: the discharge summary is removed and the report rebuilt ----------

export function s9NoDischargeSummary(): Scenario {
  const lines = [item(1, 5000, "ROOM RENT")];
  return scenario("S9 discharge summary removed", billDetails(lines), [
    outcome("DOC-03", [], {
      outcome: "could-not-run",
      reasonNotRun: "missing-document",
      missingInput: "discharge-summary",
    }),
    outcome("CLN-01", [], {
      outcome: "could-not-run",
      reasonNotRun: "missing-document",
      missingInput: "discharge-summary",
    }),
    outcome("DUP-01", []),
  ]);
}

// ---------- S10: a launch check still in shadow ----------

export function s10Shadow(): Scenario {
  const lines = [item(1, 150, "GLOVES STERILE 7.5"), item(2, 150, "GLOVES STERILE 7.5")];
  const base = scenario("S10 shadow check", billDetails(lines), [
    outcome("DUP-01", [result("DUP-01", lines, { shares: [0, rs(150)] })], {
      stateAtRun: "shadow",
    }),
    outcome("CAL-01", []),
  ]);
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      checks: base.snapshot.checks.map((c) =>
        c.checkId === "chk_dup-01" ? { ...c, state: "shadow" as const } : c,
      ),
    },
  };
}

// ---------- the Bill Breakdown worked examples (BR5) ----------

/**
 * The first Bill Breakdown example: a total of ₹1,00,000, ₹4,000 unread, read lines of ₹96,000;
 * ₹5,700 Likely error (high), ₹2,300 Worth asking (₹1,800 plus ₹500 on a price line) and ₹800 of a
 * low-confidence Likely error that counts as Worth asking.
 */
export function breakdownExample(
  opts: { totalAbove?: boolean; withholdReference?: boolean } = {},
): Scenario {
  // 8,800 of flagged lines plus the rest: ₹96,000 read, or ₹95,000 when the total is above them.
  const restRupees = opts.totalAbove ? 86_200 : 87_200;
  const lines = [
    item(1, 5700, "SURGICAL PACK"),
    item(2, 1800, "DRESSING KIT"),
    item(3, 500, "ONDANSETRON 4MG", { category: "Pharmacy (drugs)" }),
    item(4, 800, "CANNULA 20G"),
    item(5, restRupees, "ROOM AND SERVICES", { category: "Room & Boarding" }),
  ];
  const details = billDetails(lines, {
    billTotal: rs(100_000),
    unassessedAmount: rs(4000),
    unreadLines: [{ billDocumentId: did(1), page: 2, reason: "illegible" }],
  });
  const outcomes: CheckOutcome[] = [
    outcome("CAL-01", [
      result("CAL-01", [lines[0]], { shares: [rs(5700)] }),
      result("CAL-01", [lines[1]], {
        shares: [rs(1800)],
        suggestedClass: "worth-asking",
        confidence: "medium",
      }),
      result("CAL-01", [lines[3]], { shares: [rs(800)], confidence: "low" }),
    ]),
    outcome("RX-02", [
      result("RX-02", [lines[2]], {
        shares: [rs(500)],
        suggestedClass: "worth-asking",
        confidence: "medium",
        ...(opts.withholdReference
          ? {}
          : { reference: { list: "nppa-ceiling" as const, version: "2026-11", itemKey: "OND-4" } }),
      }),
    ]),
  ];
  if (opts.totalAbove) {
    outcomes.push(
      outcome("CAL-03", [
        result("CAL-03", [], { affectedAmount: rs(1000), documentRefs: [fid(1)] }),
      ]),
    );
  }
  const name = opts.totalAbove
    ? "Breakdown with a printed total above its lines"
    : opts.withholdReference
      ? "Breakdown with a withheld finding"
      : "Breakdown worked example";
  return scenario(name, details, outcomes);
}

// ---------- S11: the printed total is ₹1,000 above the lines ----------

export function s11TotalAbove(): Scenario {
  return { ...breakdownExample({ totalAbove: true }), name: "S11 printed total above lines" };
}

// ---------- S13: a price finding above MRP ----------

export function s13AboveMrp(withPrice = true): Scenario {
  const lines = [
    item(1, 450, "PANTOPRAZOLE 40 INJ", { category: "Pharmacy (drugs)" }),
    item(2, 150, "GLOVES STERILE 7.5"),
    item(3, 150, "GLOVES STERILE 7.5"),
  ];
  const outcomes = [
    outcome("DUP-01", [result("DUP-01", [lines[1], lines[2]], { shares: [0, rs(150)] })]),
    outcome(
      "RX-01",
      withPrice
        ? [
            result("RX-01", [lines[0]], {
              shares: [rs(100)],
              reference: { list: "printed-mrp", version: "as-printed", value: rs(350) },
            }),
          ]
        : [],
    ),
  ];
  return scenario(
    withPrice ? "S13 above MRP" : "S13 no price finding",
    billDetails(lines),
    outcomes,
  );
}

// ---------- S15: an implant above its device price cap ----------

export function s15ImplantCap(): Scenario {
  const stent = item(1, 60_000, "DRUG ELUTING STENT", { category: "Implants & Devices" });
  const base = scenario("S15 implant above device cap", billDetails([stent]), [
    outcome("IMP-02", [
      result("IMP-02", [stent], {
        shares: [rs(25_000)],
        reference: {
          list: "nppa-device-cap",
          version: "2026-11",
          itemKey: "DES-1",
          value: rs(35_000),
        },
      }),
    ]),
  ]);
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      labellingSettings: {
        complexCategories: ["ICU/HDU", "Implants & Devices"],
        medicalNecessityIsComplex: true,
      },
    },
  };
}

// ---------- S16: a drug's confidence moves from medium to high ----------

export function s16Confidence(confidence: "medium" | "high"): Scenario {
  const drug = item(1, 1200, "PARACETAMOL 500 INJ", { category: "Pharmacy (drugs)" });
  return scenario(`S16 confidence ${confidence}`, billDetails([drug]), [
    outcome("RX-02", [
      result("RX-02", [drug], {
        shares: [rs(200)],
        confidence,
        reference: { list: "nppa-ceiling", version: "2026-11", itemKey: "PCM-500-INJ" },
      }),
    ]),
  ]);
}

// ---------- S18: a bill whose total cannot be read ----------

export function s18NoTotal(): Scenario {
  const base = s6AlreadyPaid();
  const details: ReportBillDetailsInput = { ...base.details, unassessedAmount: rs(700) };
  delete details.billTotal;
  delete details.balanceDue;
  return {
    ...base,
    name: "S18 total not read",
    details: { ...details, billStage: "at-discharge" },
  };
}

// ---------- S19: a finding missing its reference, on a bill with no other findings ----------

export function s19MissingReference(): Scenario {
  const drug = item(1, 1200, "PARACETAMOL 500 INJ", { category: "Pharmacy (drugs)" });
  const other = item(2, 5000, "ROOM RENT", { category: "Room & Boarding" });
  return scenario("S19 missing reference", billDetails([drug, other]), [
    outcome("RX-02", [
      result("RX-02", [drug], { shares: [rs(500)], suggestedClass: "worth-asking" }),
    ]),
    outcome("DUP-01", []),
  ]);
}

// ---------- S20: no timeline for the State authority step ----------

export function s20NoStateTimeline(): Scenario {
  return {
    ...s4NoFindings(),
    name: "S20 no state authority timeline",
    timelines: ALL_TIMELINES.filter((t) => t.step !== "state-authority"),
  };
}

// ---------- S21: the first-look revision ----------

export function s21FirstLook(): Scenario {
  return { ...breakdownExample(), name: "S21 first look", purpose: "first-look" };
}

// ---------- one rupee counted once (BR3.3) ----------

/** Two findings on one ₹2,000 line: a duplicate (₹2,000, LE high) and a price (₹300, WA medium). */
export function countedOnceDuplicateFirst(): Scenario {
  const ward = item(1, 2000, "ONDANSETRON 4MG", { category: "Pharmacy (drugs)" });
  const twin = item(2, 2000, "ONDANSETRON 4MG", { category: "Pharmacy (drugs)" });
  return scenario("Counted once: duplicate first", billDetails([ward, twin]), [
    outcome("DUP-01", [result("DUP-01", [ward, twin], { shares: [0, rs(2000)] })]),
    outcome("RX-02", [
      result("RX-02", [twin], {
        shares: [rs(300)],
        suggestedClass: "worth-asking",
        confidence: "medium",
        reference: { list: "nppa-ceiling", version: "2026-11", itemKey: "OND-4" },
      }),
    ]),
  ]);
}

/** Two findings on one ₹2,000 line: a price (₹300, LE high) and a stay (₹2,000, WA medium). */
export function countedOncePriceFirst(): Scenario {
  const room = item(1, 2000, "ROOM RENT DAY 4", { category: "Room & Boarding" });
  return scenario("Counted once: price first", billDetails([room]), [
    outcome("RX-02", [
      result("RX-02", [room], {
        shares: [rs(300)],
        reference: { list: "nppa-ceiling", version: "2026-11", itemKey: "RM-1" },
      }),
    ]),
    outcome("LOS-01", [
      result("LOS-01", [room], {
        shares: [rs(2000)],
        suggestedClass: "worth-asking",
        confidence: "medium",
      }),
    ]),
  ]);
}

/** Every build-level scenario, for the checks that hold for all of them. */
export function allScenarios(): Scenario[] {
  const s8 = s8Correction();
  return [
    s1Gloves(),
    s2DrugDays(),
    s3IcuDuplicate(),
    s4NoFindings(),
    s5OnlyLow(),
    s6AlreadyPaid(),
    s7Bereaved(),
    s8.before,
    s8.after,
    s9NoDischargeSummary(),
    s10Shadow(),
    s11TotalAbove(),
    s13AboveMrp(true),
    s13AboveMrp(false),
    s15ImplantCap(),
    s16Confidence("medium"),
    s16Confidence("high"),
    s18NoTotal(),
    s19MissingReference(),
    s20NoStateTimeline(),
    s21FirstLook(),
    breakdownExample(),
    breakdownExample({ withholdReference: true }),
    countedOnceDuplicateFirst(),
    countedOncePriceFirst(),
  ];
}
