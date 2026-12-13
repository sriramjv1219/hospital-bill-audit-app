// Property tests for RecordBuilder (plan Step 17; NFR6.1, NFR8.1; BR5.2, BR5.6; R-14). Synthetic
// inputs only: generated line texts and hospital names carry canaries that must never be stored.
import fc from "fast-check";
import type { CheckId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import { buildRecord, scrubPlace } from "@/units/feedback-insights/record/recordBuilder";
import {
  CANARIES,
  consentedFinding,
  lineView,
  read,
  s5Input,
} from "@/tests/unit/feedback-insights/record/syntheticExtracts";

const CHECK_IDS = ["chk_dup-01", "chk_dup-02", "chk_qty-01", "chk_room-01"] as CheckId[];
const PROCEDURES = ["Appendicectomy", "Cataract surgery", "Angioplasty"];
/** Hospital values carrying an identifier; a bare name is the open point for counsel (BR5.6). */
const HOSPITAL_CANARIES = [
  "9876543210",
  "UHID-778812",
  "500034",
  "ramesh.kumar@example.com",
  "Mr. Ramesh Kumar",
  "Ph 98765 43210",
];
const LABELS = [
  "UHID",
  "MRN",
  "IP",
  "IPD",
  "UID",
  "Reg",
  "Registration",
  "Policy",
  "Mobile",
  "Phone",
  "Ph",
  "Tel",
  "Email",
  "Address",
  "Patient",
  "Name",
];

/** A generated input: lines with canary text, findings over them, procedures and ratings. */
const generatedInput = fc
  .record({
    lineCount: fc.integer({ min: 0, max: 12 }),
    findingSpecs: fc.array(
      fc.record({
        checkIds: fc.uniqueArray(fc.constantFrom(...CHECK_IDS), { minLength: 1, maxLength: 3 }),
        lineIndexes: fc.array(fc.nat({ max: 11 }), { maxLength: 4 }),
        rated: fc.boolean(),
      }),
      { maxLength: 12 },
    ),
    procedures: fc.array(fc.constantFrom(...PROCEDURES), { maxLength: 4 }),
    canary: fc.constantFrom(...CANARIES),
    hospitalCanary: fc.constantFrom(...HOSPITAL_CANARIES),
    nowMs: fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2030, 0, 1) }),
  })
  .map((spec) => {
    const { sessionId, input } = s5Input();
    const lines = Array.from({ length: spec.lineCount }, (_, i) =>
      lineView({
        originalDescription: `${spec.canary} line ${i}`,
        serviceDate: read(i % 2 === 0 ? "2026-03-04" : `${spec.canary}`),
      }),
    );
    const findings = spec.findingSpecs.map((f) =>
      consentedFinding({
        checkIds: f.checkIds,
        lineIds: f.lineIndexes.filter((i) => i < lines.length).map((i) => lines[i].lineId),
        mark: "not-pursuing",
      }),
    );
    const ratings = spec.findingSpecs.flatMap((f, i) =>
      f.rated ? [{ sessionId, findingId: findings[i].findingId, rating: "helpful" as const }] : [],
    );
    return {
      sessionId,
      input: {
        ...input,
        nowMs: spec.nowMs,
        findings,
        ratings,
        caseExtract: {
          ...input.caseExtract,
          case: {
            ...input.caseExtract.case,
            hospitalName: read(`Sunrise Hospital ${spec.hospitalCanary}`),
          },
          lines,
          clinicalSummary: { ...input.caseExtract.clinicalSummary, procedures: spec.procedures },
        },
      },
    };
  });

describe("RecordBuilder properties", () => {
  it("is deterministic apart from the record ID (NFR6.1)", () => {
    fc.assert(
      fc.property(generatedInput, ({ input }) => {
        const a = buildRecord(input);
        const b = buildRecord({ ...input, recordId: newId("JobId").slice(4) });
        expect(a.ok && b.ok).toBe(true);
        if (!a.ok || !b.ok) return;
        const withoutId = (v: unknown, id: string) => JSON.stringify(v).split(id).join("<id>");
        expect(withoutId(a.value, input.recordId)).toBe(
          withoutId(b.value, b.value.record.recordId),
        );
        expect(buildRecord(input)).toEqual(a);
      }),
      { numRuns: 100 },
    );
  });

  it("keeps no session, line or finding ID and no canary anywhere (BR5.2)", () => {
    fc.assert(
      fc.property(generatedInput, ({ sessionId, input }) => {
        const result = buildRecord(input);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const text = JSON.stringify(result.value);
        expect(text).not.toContain(sessionId);
        for (const line of input.caseExtract.lines) expect(text).not.toContain(line.lineId);
        for (const f of input.findings) expect(text).not.toContain(f.findingId);
        for (const canary of CANARIES) expect(text).not.toContain(canary);
        expect(text).not.toMatch(/ses_|lin_|fnd_|not-pursuing/);
      }),
      { numRuns: 150 },
    );
  });

  it("gives exactly one recordFirst row per (procedure, check ID) and the full explosion (R-14)", () => {
    fc.assert(
      fc.property(generatedInput, ({ input }) => {
        const result = buildRecord(input);
        if (!result.ok) throw new Error("build failed");
        const { record, groups } = result.value;
        const procedures = Math.max(1, new Set(record.procedures).size);
        const expected = record.findings.reduce(
          (sum, f) => sum + procedures * new Set(f.checkIds).size,
          0,
        );
        expect(groups).toHaveLength(expected);
        const firsts = new Map<string, number>();
        const pairs = new Set<string>();
        for (const row of groups) {
          const pair = `${row.procedure}|${row.checkId}`;
          pairs.add(pair);
          if (row.recordFirst) firsts.set(pair, (firsts.get(pair) ?? 0) + 1);
        }
        for (const pair of pairs) expect(firsts.get(pair)).toBe(1);
      }),
      { numRuns: 150 },
    );
  });

  it("never keeps a run of four digits, an @ or a listed label word (BR5.6)", () => {
    const piece = fc.oneof(
      fc.constantFrom(...LABELS),
      fc.constantFrom("Sunrise", "Hospital", "Hills", "Clinic", ",", "-", "/", "."),
      fc.stringMatching(/^[0-9]{1,8}$/),
      fc.constantFrom("a@b.in", "x@y", "@"),
      fc.string({ maxLength: 6 }),
    );
    fc.assert(
      fc.property(
        fc.array(piece, { maxLength: 8 }),
        fc.constantFrom(" ", "", "-"),
        (parts, sep) => {
          const kept = scrubPlace(parts.join(sep), 200);
          if (kept === undefined) return;
          expect(kept).not.toMatch(/\d{4,}/);
          expect(kept).not.toContain("@");
          const words = kept.toLowerCase().split(/[^\p{L}\p{N}]+/u);
          for (const label of LABELS) expect(words).not.toContain(label.toLowerCase());
        },
      ),
      { numRuns: 500 },
    );
  });
});
