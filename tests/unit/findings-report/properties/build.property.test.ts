// Property tests over synthetic bills (findings-report plan Step 14): money sums to the paisa
// (BR3.2, BR3.3, BR5.4), grouping is stable under input order (BR2.2), and class and confidence
// changes keep the finding ID (S16).
import fc from "fast-check";
import type { CheckOutcome, CheckResult, LineDigest } from "@/contracts/types/shapes";
import { buildReportHead } from "@/units/findings-report/report/reportBuilder";
import {
  billDetails,
  line,
  outcome,
  result,
  snapshot,
} from "@/tests/fixtures/synthetic/findings-report/builders";
import type { Scenario } from "@/tests/fixtures/synthetic/findings-report/scenarios";
import { GENERATED_AT, buildScenario } from "@/tests/unit/findings-report/build/runBuild";

const CLASSES = ["likely-error", "worth-asking", "explained"] as const;
const CONFIDENCES = ["high", "medium", "low"] as const;

interface Spec {
  readonly nets: number[];
  readonly credits: number[];
  readonly results: {
    readonly code: "CAL-01" | "DUP-01" | "LOS-01";
    readonly picks: number[];
    readonly fractions: number[];
    readonly cls: (typeof CLASSES)[number];
    readonly conf: (typeof CONFIDENCES)[number];
  }[];
  readonly totalsDifference: number;
  readonly gap: number;
  readonly unassessed: number;
}

const specArb: fc.Arbitrary<Spec> = fc
  .record({
    nets: fc.array(fc.integer({ min: 1, max: 5_000_000 }), { minLength: 1, maxLength: 12 }),
    credits: fc.array(fc.integer({ min: 1, max: 200_000 }), { maxLength: 2 }),
    results: fc.array(
      fc.record({
        code: fc.constantFrom("CAL-01" as const, "DUP-01" as const, "LOS-01" as const),
        picks: fc.array(fc.nat(), { minLength: 1, maxLength: 4 }),
        fractions: fc.array(fc.integer({ min: 0, max: 100 }), { minLength: 4, maxLength: 4 }),
        cls: fc.constantFrom(...CLASSES),
        conf: fc.constantFrom(...CONFIDENCES),
      }),
      { maxLength: 6 },
    ),
    totalsDifference: fc.integer({ min: 0, max: 300_000 }),
    gap: fc.integer({ min: 0, max: 300_000 }),
    unassessed: fc.integer({ min: 0, max: 500_000 }),
  })
  .filter((s) => s.credits.reduce((a, b) => a + b, 0) <= s.nets.reduce((a, b) => a + b, 0));

/** A scenario from a spec: shares are fractions of each picked line's net, so never above it. */
function scenarioOf(spec: Spec): Scenario {
  const lines: LineDigest[] = [
    ...spec.nets.map((n, i) => line(i + 1, n, { descriptionAsRead: `SYNTHETIC ITEM ${i + 1}` })),
    ...spec.credits.map((c, i) =>
      line(spec.nets.length + i + 1, -c, {
        descriptionAsRead: `CREDIT ${i + 1}`,
        lineKind: "reversal",
      }),
    ),
  ];
  const byCode = new Map<string, CheckResult[]>();
  spec.results.forEach((r) => {
    const picked = [...new Set(r.picks.map((p) => p % spec.nets.length))].map((i) => lines[i]);
    const shares = picked.map((l, i) => Math.floor((l.netAmount * r.fractions[i]) / 100));
    const res = result(r.code, picked, {
      shares,
      suggestedClass: r.cls,
      confidence: r.conf,
      kind: r.cls === "explained" ? "guidance" : "finding",
    });
    byCode.set(r.code, [...(byCode.get(r.code) ?? []), res]);
  });
  const outcomes: CheckOutcome[] = [...byCode].map(([code, results]) => outcome(code, results));
  if (spec.totalsDifference > 0) {
    outcomes.push(
      outcome("CAL-03", [result("CAL-03", [], { affectedAmount: spec.totalsDifference })]),
    );
  }
  const read = lines.reduce((s, l) => s + l.netAmount, 0);
  const details = billDetails(lines, {
    billTotal: read + spec.unassessed + spec.gap,
    unassessedAmount: spec.unassessed,
  });
  return {
    name: "property",
    details,
    outcomes,
    snapshot: snapshot(["CAL-01", "DUP-01", "LOS-01", "CAL-03"]),
    purpose: "full",
    timelines: [],
  };
}

const RUNS = { numRuns: 60 };

describe("money sums to the paisa (BR3.2, BR3.3, BR5.4)", () => {
  it("gives four parts of at least 0 that add up to the bill total, each line counted once", async () => {
    await fc.assert(
      fc.asyncProperty(specArb, async (spec) => {
        const s = scenarioOf(spec);
        const built = await buildScenario(s);
        const head = buildReportHead(built, {
          purpose: "full",
          snapshot: s.snapshot,
          timelines: [],
          generatedAt: GENERATED_AT,
        });
        expect(head.ok).toBe(true);
        if (!head.ok) return;
        const b = head.value.breakdown;
        for (const part of [b.likelyErrors, b.worthAsking, b.explained!, b.notAssessed]) {
          expect(part).toBeGreaterThanOrEqual(0);
          expect(Number.isSafeInteger(part)).toBe(true);
        }
        expect(b.likelyErrors + b.worthAsking + b.explained! + b.notAssessed).toBe(
          s.details.billTotal,
        );
        // Each line at most once: the flagged line money never passes the largest share per line,
        // and the totals money never passes the gap.
        const largest = new Map<string, number>();
        for (const e of built.evidence)
          largest.set(e.lineId, Math.max(largest.get(e.lineId) ?? 0, e.share));
        const lineMoney = [...largest.values()].reduce((a, v) => a + v, 0);
        expect(b.likelyErrors + b.worthAsking).toBeLessThanOrEqual(lineMoney + spec.gap);
        expect(b.notAssessed).toBe(spec.unassessed);
      }),
      RUNS,
    );
  });

  it("keeps every finding's shares plus its unallocated part equal to its amount", async () => {
    await fc.assert(
      fc.asyncProperty(specArb, async (spec) => {
        const built = await buildScenario(scenarioOf(spec));
        for (const f of built.findings) {
          const shares = built.evidence.filter((e) => e.findingId === f.findingId);
          expect(shares.reduce((a, e) => a + e.share, 0) + f.unallocatedDifference).toBe(
            f.affectedAmount,
          );
        }
      }),
      RUNS,
    );
  });
});

describe("grouping is stable under input order (BR2.2)", () => {
  it("gives the same findings whatever order the results and lines arrive in", async () => {
    await fc.assert(
      fc.asyncProperty(specArb, fc.nat(), async (spec, seed) => {
        const s = scenarioOf(spec);
        const rotate = <T>(xs: readonly T[]) => {
          const k = xs.length === 0 ? 0 : seed % xs.length;
          return [...xs.slice(k), ...xs.slice(0, k)].reverse();
        };
        const shuffled: Scenario = {
          ...s,
          details: { ...s.details, lines: rotate(s.details.lines) },
          outcomes: rotate(s.outcomes).map((o) =>
            o.results ? { ...o, results: rotate(o.results) } : o,
          ),
        };
        const view = (b: Awaited<ReturnType<typeof buildScenario>>) =>
          b.findings
            .map((f) => ({
              id: f.findingId,
              amount: f.affectedAmount,
              cls: f.findingClass,
              conf: f.confidence,
              lines: b.evidence
                .filter((e) => e.findingId === f.findingId)
                .map((e) => `${e.lineId}:${e.share}`)
                .sort(),
            }))
            .sort((x, y) => (x.id < y.id ? -1 : 1));
        expect(view(await buildScenario(shuffled))).toEqual(view(await buildScenario(s)));
      }),
      RUNS,
    );
  });
});

describe("class and confidence changes keep the finding ID (S16; BR2.5)", () => {
  it("derives the ID from the group key only", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("likely-error" as const, "worth-asking" as const),
        fc.constantFrom(...CONFIDENCES),
        fc.constantFrom("likely-error" as const, "worth-asking" as const),
        fc.constantFrom(...CONFIDENCES),
        async (c1, f1, c2, f2) => {
          const lines = [line(1, 50_000, { descriptionAsRead: "SYRINGE" })];
          const build = (cls: typeof c1, conf: typeof f1) =>
            buildScenario({
              name: "S16",
              details: billDetails(lines),
              outcomes: [
                outcome("CAL-01", [
                  result("CAL-01", lines, {
                    shares: [1000],
                    suggestedClass: cls,
                    confidence: conf,
                  }),
                ]),
              ],
              snapshot: snapshot(["CAL-01"]),
              purpose: "full",
              timelines: [],
            });
          const a = await build(c1, f1);
          const b = await build(c2, f2);
          expect(b.findings[0].findingId).toBe(a.findings[0].findingId);
        },
      ),
      { numRuns: 30 },
    );
  });
});
