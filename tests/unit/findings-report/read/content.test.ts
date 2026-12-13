// The read side: first look, content with marks and audience, marks and the Top 3
// (W3 to W5; BR7, BR9, BR11; R-08) (findings-report plan Step 18).
import fc from "fast-check";
import type { FindingId } from "@/contracts/types/ids";
import type { CheckResult, LineDigest } from "@/contracts/types/shapes";
import { clearLogValueValidators, registerLogValueValidator } from "@/contracts/server/log/logger";
import { readFirstLook } from "@/units/findings-report/content/firstLookReader";
import { readReportContent } from "@/units/findings-report/content/contentAssembler";
import { setMark } from "@/units/findings-report/marks/setMark";
import type { StoredFinding } from "@/units/findings-report/model/stored";
import { compareRank, topThree } from "@/units/findings-report/report/ranking";
import { registerFindingsReportLabels } from "@/units/findings-report/telemetry/labels";
import { CLASS_LABELS, TEXT } from "@/units/findings-report/wording/labels";
import { TIPS } from "@/units/findings-report/wording/tips";
import {
  billDetails,
  line,
  outcome,
  result,
  snapshot,
} from "@/tests/fixtures/synthetic/findings-report/builders";
import {
  breakdownExample,
  rs,
  s5OnlyLow,
  s7Bereaved,
  s8Correction,
  s13AboveMrp,
  s21FirstLook,
  type Scenario,
} from "@/tests/fixtures/synthetic/findings-report/scenarios";
import { captureLogs } from "@/tests/unit/contracts/harness/logCapture";
import { NOW, SESSION, publish, readSide } from "@/tests/unit/findings-report/read/harness";

beforeAll(() => {
  registerFindingsReportLabels();
  registerLogValueValidator("bill-analysis", "checkId", (v) => /^chk_[a-z]{2,3}-\d{2}$/.test(v));
});
afterAll(() => clearLogValueValidators());

const plain = { patientDeceased: false };
const text = (p: { segments: { text: string }[] }) => p.segments.map((s) => s.text).join("");

async function content(store: ReturnType<typeof readSide>["store"], extra = {}) {
  const r = await readReportContent(
    store,
    { sessionId: SESSION, audience: plain, includeDisputePack: false, ...extra },
    NOW,
  );
  if (!r.ok) throw new Error(`content refused: ${r.error.code}`);
  return r.value;
}

/** n made-up price-style findings on their own lines, alternating Likely error and Worth asking. */
function manyFindings(n: number): Scenario {
  const lines: LineDigest[] = Array.from({ length: n }, (_, i) =>
    line(i + 1, rs(1000 + i * 100), {
      descriptionAsRead: `SYNTHETIC KIT ${String.fromCharCode(65 + i)}`,
    }),
  );
  const results: CheckResult[] = lines.map((l, i) =>
    result("CAL-01", [l], {
      shares: [rs(100 + i * 10)],
      suggestedClass: i % 2 === 0 ? "likely-error" : "worth-asking",
      confidence: i % 3 === 0 ? "medium" : "high",
    }),
  );
  return {
    name: `${n} findings`,
    details: billDetails(lines),
    outcomes: [outcome("CAL-01", results)],
    snapshot: snapshot(["CAL-01"]),
    purpose: "full",
    timelines: [],
  };
}

describe("the first look (W3; BR7.1 to BR7.4)", () => {
  it("is NOT_FOUND before a first-look run, then the count, topics and bill figures only", async () => {
    const { store, publisher } = readSide();
    const none = await readFirstLook(store, SESSION);
    expect(!none.ok && none.error.code).toBe("NOT_FOUND");
    await publish(publisher, s21FirstLook());
    const look = await readFirstLook(store, SESSION);
    expect(look.ok && look.value).toMatchObject({ count: 4, totalBilled: rs(100_000) });
    const json = JSON.stringify(look);
    for (const label of Object.values(CLASS_LABELS)) expect(json).not.toContain(label);
  });
});

describe("reportContent (W4)", () => {
  it("is NOT_FOUND before a report, and logs the read", async () => {
    const { store, publisher } = readSide();
    const logs = captureLogs();
    try {
      const none = await readReportContent(store, {
        sessionId: SESSION,
        audience: plain,
        includeDisputePack: false,
      });
      expect(!none.ok && none.error.code).toBe("NOT_FOUND");
      await publish(publisher, breakdownExample());
      await content(store);
      expect(logs.lines().map((l) => l.event)).toEqual(
        expect.arrayContaining(["report-content-failed", "report-content-served"]),
      );
      expect(logs.lines().find((l) => l.event === "report-content-served")).toMatchObject({
        runPurpose: "full",
      });
    } finally {
      logs.stop();
    }
  });

  it("S5: folds low-confidence findings and leaves the Top 3 empty", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, s5OnlyLow());
    const c = await content(store);
    expect(c.summary.topThree).toEqual([]);
    expect(c.findingsByCategory.folded.findings).toHaveLength(2);
    expect(c.billingDeskSummary).toMatchObject({
      source: "top-three",
      pleaseCorrect: [],
      pleaseExplain: [],
    });
  });

  it("S7: phrases the tips for a bereaved family only when the audience says so", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, s7Bereaved());
    const bereaved = await content(store, { audience: { patientDeceased: true } });
    const ordinary = await content(store);
    expect(bereaved.nextSteps.nextTimeTips.map(text)).toEqual(TIPS.map((t) => t.bereaved));
    expect(ordinary.nextSteps.nextTimeTips.map(text)).toEqual(TIPS.map((t) => t.text));
  });

  it("S13: shows the NPPA pointer with a price finding", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, s13AboveMrp(true));
    expect((await content(store)).nextSteps.nppaPointer).toBeDefined();
  });

  it("adds the dispute pack with the offered letters only when asked (BR11.3)", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, breakdownExample());
    const without = await content(store);
    expect(without.disputePack).toBeUndefined();
    const withPack = await content(store, { includeDisputePack: true });
    expect(withPack.disputePack!.letters.map((l) => l.letterType)).toEqual(
      withPack.nextSteps.letters.map((l) => l.letterType),
    );
    expect(withPack.disputePack!.evidenceIndex.length).toBeGreaterThan(0);
  });

  it("S21 (R-08 read half): a first-look payload holds no class, amount or finding name", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, s21FirstLook());
    const c = await content(store, { includeDisputePack: true });
    const { versions: _v, limitations: _l, disclaimers: _d, nextSteps, ...rest } = c;
    void _v;
    void _l;
    void _d;
    const json = JSON.stringify({ ...rest, letters: nextSteps.letters });
    expect(json).not.toContain("₹");
    for (const label of Object.values(CLASS_LABELS)) expect(json).not.toContain(label);
    expect(c.disputePack).toBeUndefined();
    expect(c.nextSteps.letters).toEqual([]);
  });
});

describe("marks (W5; BR2.5, BR11)", () => {
  it("refuses a finding outside the served revision and accepts any class", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, breakdownExample());
    const c = await content(store);
    const outside = await setMark(store, {
      sessionId: SESSION,
      findingId: "fnd_0000000000000000000000" as FindingId,
      mark: "will-ask",
    });
    expect(!outside.ok && outside.error.code).toBe("NOT_FOUND");
    const folded = c.findingsByCategory.folded.findings[0];
    expect(
      (
        await setMark(
          store,
          { sessionId: SESSION, findingId: folded.findingId, mark: "will-ask" },
          NOW,
        )
      ).ok,
    ).toBe(true);
    const after = await content(store);
    expect(after.findingsByCategory.folded.findings[0].mark).toBe("will-ask");
    expect(after.checklist.items.map((i) => i.findingId)).toEqual([folded.findingId]);
  });

  it("S8: after a line correction, a returning finding keeps its mark and a gone one is hidden", async () => {
    const { store, publisher } = readSide();
    const { before, after } = s8Correction();
    await publish(publisher, before);
    const first = await content(store);
    const ids = first.findingsByCategory.groups.flatMap((g) => g.findings.map((f) => f.findingId));
    for (const id of ids)
      await setMark(store, { sessionId: SESSION, findingId: id, mark: "will-ask" }, NOW);
    await publish(publisher, after);
    const second = await content(store);
    const shown = second.findingsByCategory.groups.flatMap((g) => g.findings);
    expect(shown).toHaveLength(1);
    expect(shown[0].mark).toBe("will-ask");
    expect(second.checklist.items.map((i) => i.findingId)).toEqual([shown[0].findingId]);
    const marks = await store.readMarks(SESSION);
    expect(marks.ok && Object.keys(marks.value!.marks)).toHaveLength(2);
    // It shows again if the finding returns.
    await publish(publisher, before);
    const third = await content(store);
    expect(third.checklist.items).toHaveLength(2);
  });

  it("S14: 11 eligible Will ask findings give 8 on the desk summary in rank order, and 3 more", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, manyFindings(11));
    const c = await content(store);
    const all = c.findingsByCategory.groups.flatMap((g) => g.findings);
    expect(all).toHaveLength(11);
    for (const f of all)
      await setMark(store, { sessionId: SESSION, findingId: f.findingId, mark: "will-ask" }, NOW);
    const desk = (await content(store)).billingDeskSummary;
    expect(desk.source).toBe("will-ask");
    expect(desk.pleaseCorrect.length + desk.pleaseExplain.length).toBe(8);
    expect(desk).toMatchObject({ moreCount: 3, moreText: TEXT.deskMore(3) });
    expect(desk.chooseText).toBeUndefined();
  });

  it("S17: a Top 3 finding marked Not pursuing leaves the Top 3 and the desk summary", async () => {
    const { store, publisher } = readSide();
    await publish(publisher, manyFindings(5));
    const before = await content(store);
    const [top, second] = before.summary.topThree;
    await setMark(
      store,
      { sessionId: SESSION, findingId: top.findingId, mark: "not-pursuing" },
      NOW,
    );
    const after = await content(store);
    expect(after.summary.topThree.map((t) => t.findingId)).not.toContain(top.findingId);
    expect(after.summary.topThree[0].findingId).toBe(second.findingId);
    const desk = [
      ...after.billingDeskSummary.pleaseCorrect,
      ...after.billingDeskSummary.pleaseExplain,
    ];
    expect(desk.map((d) => d.findingId)).not.toContain(top.findingId);
  });
});

describe("the Top 3 order (BR9.2)", () => {
  const LIKELIHOOD = {
    "likely-error": { high: 900, medium: 700 },
    "worth-asking": { high: 500, medium: 350 },
  };
  const SIX_OVER = { low: 6, medium: 3, high: 2 } as const;

  it("follows the section 11 example: A, C, B", () => {
    const f = (
      id: string,
      amount: number,
      cls: "likely-error" | "worth-asking",
      conf: "high" | "medium",
      effort: "low" | "medium" | "high",
    ) =>
      ({
        findingId: id,
        plainName: id,
        kind: "finding",
        affectedAmount: amount,
        findingClass: cls,
        confidence: conf,
        effort,
      }) as unknown as StoredFinding;
    const list = [
      f("B", rs(6000), "worth-asking", "medium", "high"),
      f("C", rs(4000), "likely-error", "medium", "medium"),
      f("A", rs(2000), "likely-error", "high", "low"),
    ];
    expect(topThree(list).map((x) => x.findingId)).toEqual(["A", "C", "B"]);
    expect(
      topThree(list, { A: { mark: "not-pursuing", markedAt: NOW() } }).map((x) => x.findingId),
    ).toEqual(["C", "B"]);
  });

  it("equals a reference sort on exact rational scores", () => {
    const arb = fc.array(
      fc.record({
        amount: fc.integer({ min: 0, max: 10_000_000 }),
        cls: fc.constantFrom("likely-error" as const, "worth-asking" as const),
        conf: fc.constantFrom("high" as const, "medium" as const),
        effort: fc.constantFrom("low" as const, "medium" as const, "high" as const),
      }),
      { maxLength: 12 },
    );
    fc.assert(
      fc.property(arb, (xs) => {
        const findings = xs.map(
          (x, i) =>
            ({
              findingId: `fnd_${String(i).padStart(22, "0")}`,
              plainName: `P${i}`,
              kind: "finding",
              affectedAmount: x.amount,
              findingClass: x.cls,
              confidence: x.conf,
              effort: x.effort,
            }) as unknown as StoredFinding,
        );
        // score × 6 is a whole number, since effort is 1, 2 or 3.
        const key = (f: StoredFinding) =>
          BigInt(f.affectedAmount) *
          BigInt(LIKELIHOOD[f.findingClass as "likely-error"][f.confidence as "high"]) *
          BigInt(SIX_OVER[f.effort]);
        const reference = [...findings].sort((a, b) => {
          const ka = key(a);
          const kb = key(b);
          return ka === kb ? compareRank(a, b) : ka > kb ? -1 : 1;
        });
        expect(topThree(findings).map((f) => f.findingId)).toEqual(
          reference.slice(0, 3).map((f) => f.findingId),
        );
      }),
      { numRuns: 200 },
    );
  });
});
