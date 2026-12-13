// Letters, session data, the consented extract and the FindingClassifier (W6, W8; BR10, BR14;
// R-08, R-15; CN-22) (findings-report plan Step 18).
import { LETTER_TYPES, ConsentedExtract } from "@/contracts/server/schemas/reportContent";
import { clearLogValueValidators, registerLogValueValidator } from "@/contracts/server/log/logger";
import {
  entitiesOwnedBy,
  SESSION_KEYED_ENTITIES as SESSION_KEYED_REGISTRY,
} from "@/contracts/server/registry/sessionKeyed";
import { LineIndex } from "@/units/findings-report/build/lineIndex";
import { candidateOf, group } from "@/units/findings-report/build/grouping/grouping";
import { screenFinding } from "@/units/findings-report/build/screening/screening";
import { profileFor } from "@/units/findings-report/wording/profiles";
import { classify, findingClassifier } from "@/units/findings-report/classifier/findingClassifier";
import { readCurrent } from "@/units/findings-report/content/readCurrent";
import { generateLetter } from "@/units/findings-report/letters/generateLetter";
import { buildLetter } from "@/units/findings-report/letters/letterGenerator";
import { setMark } from "@/units/findings-report/marks/setMark";
import {
  SESSION_KEYED_ENTITIES,
  consentedExtract,
  deleteSessionData,
} from "@/units/findings-report/session/sessionData";
import { registerFindingsReportLabels } from "@/units/findings-report/telemetry/labels";
import { LETTER_DISCLAIMER } from "@/units/findings-report/wording/disclaimers";
import { LETTER_TEMPLATES } from "@/units/findings-report/wording/letters/templates";
import { TEXT } from "@/units/findings-report/wording/labels";
import {
  billDetails,
  chk,
  line,
  outcome,
  result,
  snapshot,
} from "@/tests/fixtures/synthetic/findings-report/builders";
import {
  breakdownExample,
  rs,
  s1Gloves,
  s2DrugDays,
  s3IcuDuplicate,
  s4NoFindings,
  s5OnlyLow,
  s6AlreadyPaid,
  s21FirstLook,
  type Scenario,
} from "@/tests/fixtures/synthetic/findings-report/scenarios";
import { captureLogs } from "@/tests/unit/contracts/harness/logCapture";
import { buildScenario } from "@/tests/unit/findings-report/build/runBuild";
import { NOW, SESSION, publish, readSide } from "@/tests/unit/findings-report/read/harness";

beforeAll(() => {
  registerFindingsReportLabels();
  registerLogValueValidator("bill-analysis", "checkId", (v) => /^chk_[a-z]{2,3}-\d{2}$/.test(v));
});
afterAll(() => clearLogValueValidators());

/** A bill that offers all five letters: a duplicate, an itemised-bill ask and an implant ask. */
function allLetters(): Scenario {
  const lines = [
    line(1, rs(150), { descriptionAsRead: "GLOVES" }),
    line(2, rs(150), { descriptionAsRead: "GLOVES" }),
    line(3, rs(60_000), { descriptionAsRead: "KNEE IMPLANT", category: "Implants & Devices" }),
  ];
  return {
    name: "all letters",
    details: billDetails(lines),
    outcomes: [
      outcome("DUP-01", [
        result("DUP-01", lines.slice(0, 2), {
          shares: [0, rs(150)],
          settlingDocument: "itemised-bill",
        }),
      ]),
      outcome("DUP-05", [
        result("DUP-05", [lines[2]], {
          shares: [rs(5000)],
          suggestedClass: "worth-asking",
          settlingDocument: "implant-invoice",
        }),
      ]),
    ],
    snapshot: snapshot(["DUP-01", "DUP-05"]),
    purpose: "full",
    timelines: [],
  };
}

/** A bill with one guidance finding and one ordinary finding. */
function withGuidance(): Scenario {
  const lines = [
    line(1, rs(150), { descriptionAsRead: "GLOVES" }),
    line(2, rs(150), { descriptionAsRead: "GLOVES" }),
    line(3, rs(900), { descriptionAsRead: "GUIDED ITEM" }),
  ];
  return {
    name: "guidance",
    details: billDetails(lines),
    outcomes: [
      outcome("DUP-01", [result("DUP-01", lines.slice(0, 2), { shares: [0, rs(150)] })]),
      outcome("CAL-01", [
        result("CAL-01", [lines[2]], {
          shares: [0],
          kind: "guidance",
          suggestedClass: "explained",
        }),
      ]),
    ],
    snapshot: snapshot(["DUP-01", "CAL-01"]),
    purpose: "full",
    timelines: [],
  };
}

describe("letters (W6; BR10)", () => {
  it("builds each of the five types, dated in IST, with the disclaimer apart from the body", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, allLetters());
    for (const letterType of LETTER_TYPES) {
      const letter = await generateLetter(store, { sessionId: SESSION, letterType }, NOW);
      expect(letter.ok).toBe(true);
      if (!letter.ok) continue;
      expect(letter.value.letterType).toBe(letterType);
      expect(letter.value.body).toContain("12 Mar 2026");
      expect(letter.value.body).toContain(TEXT.patientPlaceholder);
      expect(letter.value.body).not.toContain(LETTER_DISCLAIMER);
      expect(letter.value.disclaimer).toBe(LETTER_DISCLAIMER);
      expect(letter.value.text.endsWith(LETTER_DISCLAIMER)).toBe(true);
    }
  });

  it("S6: offers and builds the refund letter for a paid bill", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, s6AlreadyPaid());
    const letter = await generateLetter(
      store,
      { sessionId: SESSION, letterType: "revised-bill-or-refund" },
      NOW,
    );
    expect(letter.ok && letter.value.body).toContain("GLOVES STERILE 7.5");
  });

  it("uses the bereaved variant when the audience says so (S7)", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, s6AlreadyPaid());
    const bereaved = await generateLetter(
      store,
      { sessionId: SESSION, letterType: "billing-query-list", audience: { patientDeceased: true } },
      NOW,
    );
    const ordinary = await generateLetter(
      store,
      { sessionId: SESSION, letterType: "billing-query-list" },
      NOW,
    );
    expect(bereaved.ok && bereaved.value.body).toContain("passed away");
    expect(ordinary.ok && ordinary.value.body).not.toContain("passed away");
  });

  it("refuses a letter that is not offered, and any letter on a first-look revision (R-08)", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, s1Gloves());
    const notOffered = await generateLetter(
      store,
      { sessionId: SESSION, letterType: "implant-package-request" },
      NOW,
    );
    expect(!notOffered.ok && notOffered.error.code).toBe("VALIDATION_FAILED");
    const other = readSide();
    await publish(other.publisher, s21FirstLook());
    const firstLook = await generateLetter(
      other.store,
      { sessionId: SESSION, letterType: "grievance-escalation" },
      NOW,
    );
    expect(!firstLook.ok && firstLook.error.code).toBe("VALIDATION_FAILED");
  });

  it("R-15: a guidance finding marked Will ask gives no sentence in any letter", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, withGuidance());
    const current = await readCurrent(store, SESSION);
    if (!current.ok) throw new Error("no report");
    const guidance = current.value.data.findings.find((f) => f.kind === "guidance")!;
    await setMark(
      store,
      { sessionId: SESSION, findingId: guidance.findingId, mark: "will-ask" },
      NOW,
    );
    for (const letterType of LETTER_TYPES) {
      const letter = await generateLetter(store, { sessionId: SESSION, letterType }, NOW);
      if (letter.ok) expect(letter.value.body).not.toContain("GUIDED ITEM");
    }
  });

  it("gives INTERNAL and letter-wording-failed with the template ID only when the guard refuses", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, s1Gloves());
    const current = await readCurrent(store, SESSION);
    if (!current.ok) throw new Error("no report");
    const bad = LETTER_TEMPLATES.map((t) =>
      t.letterType === "billing-query-list" ? { ...t, body: [...t.body, "This is a scam."] } : t,
    );
    const logs = captureLogs();
    try {
      const letter = buildLetter({
        data: current.value.data,
        purpose: "full",
        marks: {},
        letterType: "billing-query-list",
        patientDeceased: false,
        now: NOW(),
        templates: bad,
      });
      expect(!letter.ok && letter.error.code).toBe("INTERNAL");
      const event = logs.lines().find((l) => l.event === "letter-wording-failed")!;
      expect(Object.keys(event).sort()).toEqual(["event", "level", "templateId", "time"]);
      expect(event.templateId).toBe("letter-billing-query-list");
    } finally {
      logs.stop();
    }
  });
});

describe("session data (W8; BR14)", () => {
  it("lists exactly the registry's findings-report entities and their children", () => {
    const owned = SESSION_KEYED_REGISTRY.filter((e) => e.ownerUnit === "findings-report").flatMap(
      (e) => [e.entity, ...e.children],
    );
    expect([...SESSION_KEYED_ENTITIES].sort()).toEqual(owned.sort());
    expect(
      entitiesOwnedBy("findings-report").every((e) => SESSION_KEYED_ENTITIES.includes(e)),
    ).toBe(true);
  });

  it("deletes everything, is safe to repeat, and every later write is SESSION_INVALID", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, s21FirstLook());
    await publish(publisher, breakdownExample());
    const current = await readCurrent(store, SESSION);
    if (!current.ok) throw new Error("no report");
    await setMark(
      store,
      { sessionId: SESSION, findingId: current.value.data.findings[0].findingId, mark: "will-ask" },
      NOW,
    );
    expect(await deleteSessionData(store, SESSION)).toEqual({ ok: true, value: { deleted: true } });
    expect(await deleteSessionData(store, SESSION)).toEqual({ ok: true, value: { deleted: true } });
    expect(await store.listSession(SESSION)).toEqual({ ok: true, value: [] });
    const writes = await Promise.all([
      store.replaceMarks(SESSION, { schemaVersion: 1, marks: {} }),
      store.openRevision(SESSION, 0, current.value.header.reportId),
      store.writeChunk(SESSION, 1, "findings", 0, {
        schemaVersion: 1,
        part: "findings",
        items: [],
      }),
      store.publish(SESSION, 1),
    ]);
    for (const w of writes) expect(!w.ok && w.error.code).toBe("SESSION_INVALID");
    const build = await publisher.buildFindings({
      sessionId: SESSION,
      run: {
        checkRunId: current.value.header.checkRunId,
        purpose: "full",
        ruleLibraryVersion: "1.2026-12-02",
      },
      outcomes: [],
      snapshot: snapshot([]),
      billDetails: billDetails([]),
    });
    expect(!build.ok && build.error.code).toBe("SESSION_INVALID");
  });

  it("stores no letter and no audience in any document", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, allLetters());
    for (const letterType of LETTER_TYPES) {
      await generateLetter(
        store,
        { sessionId: SESSION, letterType, audience: { patientDeceased: true } },
        NOW,
      );
    }
    const stored = store.storedItemsFor(SESSION).join("\n");
    expect(stored).not.toContain("patientDeceased");
    expect(stored).not.toContain("passed away");
    expect(stored).not.toContain(TEXT.patientPlaceholder);
    expect(stored).not.toContain("Thank you,");
  });
});

describe("the consented extract (BR14.2)", () => {
  it("holds IDs, classes, amounts, routes, marks and line IDs, and no wording or line text", async () => {
    const { store, publisher } = readSide();
    expect(await consentedExtract(store, SESSION)).toEqual({ ok: true, value: { findings: [] } });
    await publish(publisher, s2DrugDays());
    const current = await readCurrent(store, SESSION);
    if (!current.ok) throw new Error("no report");
    await setMark(
      store,
      {
        sessionId: SESSION,
        findingId: current.value.data.findings[0].findingId,
        mark: "not-pursuing",
      },
      NOW,
    );
    const extract = await consentedExtract(store, SESSION);
    expect(extract.ok).toBe(true);
    if (!extract.ok) return;
    expect(ConsentedExtract.safeParse(extract.value).success).toBe(true);
    expect(extract.value.findings[0]).toMatchObject({
      mark: "not-pursuing",
      affectedAmount: rs(800),
    });
    expect(extract.value.findings[0].lineIds).toHaveLength(3);
    const json = JSON.stringify(extract.value);
    expect(json).not.toContain("PARACETAMOL");
    expect(json).not.toContain(current.value.data.findings[0].plainName);
  });
});

describe("the FindingClassifier (CN-22, CN-IF2)", () => {
  it.each(
    [s1Gloves(), s2DrugDays(), s3IcuDuplicate(), s4NoFindings(), s5OnlyLow()].map(
      (s) => [s.name, s] as const,
    ),
  )("%s: gives the same class and route as the full builder, with no wording", async (_name, s) => {
    const built = await buildScenario(s);
    const classified = await findingClassifier.classify({
      outcomes: s.outcomes,
      billDetails: s.details,
      snapshot: s.snapshot,
    });
    expect(classified.ok).toBe(true);
    if (!classified.ok) return;
    const pick = (f: {
      groupKey: string;
      findingClass: string;
      confidence: string;
      route: string;
    }) => ({
      groupKey: f.groupKey,
      findingClass: f.findingClass,
      confidence: f.confidence,
      route: f.route,
    });
    const byKey = (a: { groupKey: string }, b: { groupKey: string }) =>
      a.groupKey < b.groupKey ? -1 : 1;
    expect(classified.value.findings.map(pick).sort(byKey)).toEqual(
      built.findings.map(pick).sort(byKey),
    );
    for (const f of classified.value.findings) {
      expect(Object.keys(f).sort()).toEqual(
        [
          "amount",
          "checkId",
          "confidence",
          "findingClass",
          "groupKey",
          "lineIds",
          "route",
          "unallocatedDifference",
        ].sort(),
      );
    }
  });

  it("withholds the same findings as buildFindings on the same input (review R-05)", async () => {
    const lines = [
      line(1, rs(150), { descriptionAsRead: "GLOVES" }),
      line(2, rs(150), { descriptionAsRead: "GLOVES" }),
      line(3, rs(5000), { descriptionAsRead: "SYNTHETIC STENT", category: "Implants & Devices" }),
      line(4, rs(80), { descriptionAsRead: "SYNTHETIC TABLET", category: "Pharmacy (drugs)" }),
      line(5, rs(40), { descriptionAsRead: "SYRINGE" }),
    ];
    const s: Scenario = {
      name: "withholding",
      details: billDetails(lines),
      outcomes: [
        // Kept: a duplicate with its line shares.
        outcome("DUP-01", [result("DUP-01", lines.slice(0, 2), { shares: [0, rs(150)] })]),
        // Withheld: a charge with no line shares (lineShares).
        outcome("DUP-05", [result("DUP-05", [lines[2]], { affectedAmount: rs(500) })]),
        // Withheld: no line and no document (evidence).
        outcome("CAL-03", [result("CAL-03", [], { affectedAmount: rs(90), documentRefs: [] })]),
        // Withheld: a price check with no reference list (reference).
        outcome("RX-01", [result("RX-01", [lines[3]], { shares: [rs(20)] })]),
      ],
      snapshot: snapshot(["DUP-01", "DUP-05", "CAL-03", "RX-01"]),
      purpose: "full",
      timelines: [],
    };
    const built = await buildScenario(s);
    expect(built.withheld.map((w) => w.fieldName).sort()).toEqual(
      ["evidence", "lineShares", "reference"].sort(),
    );
    const classified = await classify({
      outcomes: s.outcomes,
      billDetails: s.details,
      snapshot: s.snapshot,
    });
    expect(classified.ok).toBe(true);
    if (!classified.ok) return;
    const scored = classified.value.findings.map((f) => f.groupKey).sort();
    expect(scored).toEqual(built.findings.map((f) => f.groupKey).sort());
    for (const w of built.withheld) expect(scored).not.toContain(w.groupKey);
    expect(scored).toHaveLength(1);
  });

  it("shares one screening function, which refuses each wording-free case in the build's order (review R-05)", () => {
    const lines = [line(1, rs(150), { descriptionAsRead: "GLOVES" })];
    const index = new LineIndex(billDetails(lines));
    const [g] = group(
      [candidateOf(chk("DUP-01"), result("DUP-01", lines, { shares: [rs(150)] }), index)],
      index,
    );
    const known = profileFor("chk_dup-01") !== undefined;
    expect(known).toBe(true);
    const passed = screenFinding(g, index, known);
    expect("refusal" in passed).toBe(false);
    if (!("refusal" in passed)) expect(passed.category).toBe("Medical Consumables");
    // The amount check cannot fail on a result the money step built (shares are cut back to the
    // amount), so it is shown on a hand-altered finding.
    const refusals = [
      screenFinding(g, index, false),
      screenFinding({ ...g, hasLineShares: false }, index, known),
      screenFinding({ ...g, lineIds: [], documentRefs: [] }, index, known),
      screenFinding({ ...g, checkId: chk("RX-01"), references: [] }, index, known),
      screenFinding({ ...g, affectedAmount: g.affectedAmount + 1 }, index, known),
      screenFinding({ ...g, unallocated: -1, affectedAmount: g.affectedAmount - 1 }, index, known),
    ].map((r) => ("refusal" in r ? r.refusal.fieldName : "passed"));
    expect(refusals).toEqual([
      "profile",
      "lineShares",
      "evidence",
      "reference",
      "affectedAmount",
      "affectedAmount",
    ]);
  });

  it("refuses an inconsistent input and skips shadow outcomes", async () => {
    const s = s1Gloves();
    const shadow = await classify({
      outcomes: s.outcomes.map((o) => ({ ...o, stateAtRun: "shadow" as const })),
      billDetails: s.details,
      snapshot: s.snapshot,
    });
    expect(shadow.ok && shadow.value.findings).toEqual([]);
    const stray = await classify({
      outcomes: s.outcomes,
      billDetails: billDetails([]),
      snapshot: s.snapshot,
    });
    expect(!stray.ok && stray.error.code).toBe("VALIDATION_FAILED");
  });
});
